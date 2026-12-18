// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { assistant, clearAssistant } from '@/assistant/session'

import Assistant from './Assistant.vue'

vi.mock('@modrinth/ui', async () => {
    const { default: Checkbox } =
        await import('../../../../packages/ui/src/components/base/Checkbox.vue')
    return {
        Checkbox,
        defineMessages: (messages: unknown) => messages,
        useVIntl: () => ({
            formatMessage: (message: { defaultMessage: string }) => message.defaultMessage,
        }),
    }
})

vi.mock('@modrinth/assets', async () => {
    const { h } = await import('vue')
    const icon = () => h('svg')
    return { CheckIcon: icon, MinusIcon: icon, SparklesIcon: icon }
})

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@tauri-apps/api/core')>()
    return {
        ...actual,
        invoke: vi.fn(async (command: string) => {
            if (command === 'plugin:ai|ai_get_state') {
                return {
                    settings: { enabled: true },
                    providers: [
                        {
                            provider_id: 'deepseek',
                            enabled: true,
                            has_api_key: true,
                            protocol: 'openai',
                            models: [
                                { id: 'deepseek-flash', name: 'DeepSeek Flash', enabled: true },
                            ],
                        },
                    ],
                }
            }
            if (command === 'plugin:ai|ai_assistant_instances') return []
            throw new Error(`Unexpected native command ${command}`)
        }),
    }
})

describe('assistant layout', () => {
    let wrapper: ReturnType<typeof mount<typeof Assistant>>

    beforeEach(async () => {
        localStorage.setItem('axolotl.assistant.preferences', '{"language":"en-US"}')
        clearAssistant()
        assistant.messages.push(
            { role: 'user', content: 'Install Sodium' },
            { role: 'assistant', content: 'Checking the instance.' },
            { role: 'assistant', content: 'Installation complete.' },
        )
        wrapper = mount(Assistant, {
            attachTo: document.body,
            global: {
                stubs: { RouterLink: true },
            },
        })
        await flushPromises()
    })

    afterEach(() => {
        wrapper?.unmount()
        localStorage.removeItem('axolotl.assistant.preferences')
        clearAssistant()
    })

    it('opens settings as a separate view, shows working checkboxes, and preserves the draft', async () => {
        const toggle = wrapper.get('button[aria-controls="assistant-settings"]')
        const draft = wrapper.get('textarea')
        await draft.setValue('Keep this draft')
        await toggle.trigger('click')

        expect(toggle.attributes('aria-expanded')).toBe('true')
        expect(wrapper.get('#assistant-settings').isVisible()).toBe(true)
        expect(wrapper.get('.assistant-chat').isVisible()).toBe(false)

        const checkboxes = wrapper.findAll('[role="checkbox"]')
        expect(checkboxes).toHaveLength(4)
        expect(checkboxes[0].attributes('aria-checked')).toBe('false')
        await checkboxes[0].trigger('click')
        expect(checkboxes[0].attributes('aria-checked')).toBe('true')
        expect(
            JSON.parse(localStorage.getItem('axolotl.assistant.preferences')!).allowPreview,
        ).toBe(true)

        await toggle.trigger('click')
        expect(wrapper.get('.assistant-chat').isVisible()).toBe(true)
        expect(wrapper.get('textarea').element).toBe(draft.element)
        expect(draft.element.value).toBe('Keep this draft')
    })

    it('keeps assistant replies out of the page layout class', () => {
        const pageClasses = wrapper.classes()
        const replies = wrapper.findAll('.bubble--assistant')
        expect(replies).toHaveLength(2)
        for (const reply of replies) {
            expect(reply.classes().some((name) => pageClasses.includes(name))).toBe(false)
        }
    })

    it('keeps candidates and execution records collapsed within their original turn', async () => {
        assistant.receipts.push({
            turnStart: 0,
            name: 'resource_search',
            value: { project_id: 'sodium' },
            failed: false,
            candidates: [
                {
                    title: 'Sodium',
                    url: 'https://modrinth.com/mod/sodium',
                    project_id: 'sodium',
                    source: 'modrinth',
                },
            ],
        })
        assistant.messages.push(
            { role: 'user', content: 'Thanks' },
            { role: 'assistant', content: 'You’re welcome.' },
        )
        await flushPromises()

        const rows = wrapper.findAll('.bubble--user, .turn-details')
        expect(rows.map((row) => row.classes().includes('turn-details'))).toEqual([
            false,
            true,
            false,
        ])
        const details = wrapper.get<HTMLDetailsElement>('.turn-details')
        expect(details.element.open).toBe(false)
        expect(details.get('summary').text()).toContain('Project candidates (1)')

        details.element.open = true
        expect(details.get('a').attributes('href')).toBe('https://modrinth.com/mod/sodium')
        expect(details.get('.receipt summary').text()).toBe('resource_search')
    })

    it('shows the requested action separately from its scrollable parameters', async () => {
        assistant.review = { name: 'content_remove', args: { entry_id: 'sodium.jar' } }
        try {
            await flushPromises()
            const review = wrapper.get('.review')
            expect(review.get('.review-operation').text()).toBe('content_remove')
            expect(review.get('.tool-data').text()).toContain('sodium.jar')
        } finally {
            assistant.review = null
        }
    })
})
