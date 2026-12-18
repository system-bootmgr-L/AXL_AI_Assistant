import { beforeEach, describe, expect, it, vi } from 'vitest'

import { assistant, clearAssistant, resolveAssistantReview, runAssistant } from './session'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
    invoke,
    Channel: class {
        onmessage = () => {}
    },
}))

const model = { providerId: 'deepseek', modelId: 'deepseek-flash' }
const options = { instanceId: 'fabric', allowPreview: false, allowRemove: false, shareLogs: false }
const reply = (content: string, calls: unknown[] = []) => ({
    role: 'assistant',
    content,
    tool_calls: calls,
})
const output = (structured_content: unknown) => ({ structured_content, is_error: false })

describe('Axolotl assistant', () => {
    beforeEach(() => {
        clearAssistant()
        invoke.mockReset()
    })

    it('waits for the native install job and puts its actual result into model context', async () => {
        invoke
            .mockResolvedValueOnce(
                reply('', [
                    {
                        id: 'install',
                        name: 'resource_execute_plan',
                        args: { plan_id: 'plan', revision: 1 },
                    },
                ]),
            )
            .mockResolvedValueOnce(output({ operation_id: 'operation', status: 'queued' }))
            .mockResolvedValueOnce(
                output({
                    operation_id: 'operation',
                    status: 'succeeded',
                    result: { job_id: 'job' },
                }),
            )
            .mockResolvedValueOnce(output({ job_id: 'job', status: 'succeeded' }))
            .mockResolvedValueOnce(reply('Installed.'))

        await runAssistant('Install Sodium', [], model, options, 'en-US')

        expect(invoke.mock.calls.slice(1, 4).map(([, params]) => params.call.name)).toEqual([
            'resource_execute_plan',
            'operations_get',
            'install_job_get',
        ])
        expect(invoke.mock.calls[4][1].messages.at(-1)).toMatchObject({
            role: 'tool',
            tool_call_id: 'install',
            content: '{"job_id":"job","status":"succeeded"}',
        })
        expect(assistant.receipts[0].value).toMatchObject({ job_id: 'job', status: 'succeeded' })
        expect(assistant.messages.at(-1)?.content).toBe('Installed.')
    })

    it('retains the original request and resumes an unexecuted call after the turn cap', async () => {
        let rounds = 0
        let calls = 0
        invoke.mockImplementation(async (command, params) => {
            if (command.endsWith('ai_assistant_tool')) {
                calls++
                return output({ items: [], call: params.call.id })
            }
            if (++rounds <= 24)
                return reply('', [{ id: `step-${rounds}`, name: 'resource_search', args: {} }])
            expect(
                params.messages.some(
                    ({ content }: { content: string }) => content === 'Install this long mod list',
                ),
            ).toBe(true)
            expect(params.messages.at(-1).tool_call_id).toBe('step-24')
            return reply('Done')
        })

        await runAssistant('Install this long mod list', [], model, options, 'en-US')
        expect(assistant.paused).toBe(true)
        expect(calls).toBe(23)
        await runAssistant(null, [], model, options, 'en-US')
        expect(calls).toBe(24)
        expect(assistant.receipts.map(({ turnStart }) => turnStart)).toEqual(Array(24).fill(0))
        expect(assistant.paused).toBe(false)
        expect(assistant.messages.at(-1)?.content).toBe('Done')
    })

    it('does not send a refused deletion to the native runtime', async () => {
        invoke
            .mockResolvedValueOnce(
                reply('', [
                    {
                        id: 'delete',
                        name: 'content_remove',
                        args: { instance_id: 'fabric', entry_id: 'mod.jar' },
                    },
                ]),
            )
            .mockResolvedValueOnce(reply('Kept the mod.'))
        const run = runAssistant(
            'Delete mod.jar',
            [],
            model,
            { ...options, allowRemove: true },
            'en-US',
        )

        await vi.waitFor(() => expect(assistant.review?.name).toBe('content_remove'))
        resolveAssistantReview(false)
        await run

        expect(invoke.mock.calls.every(([command]) => command.endsWith('ai_assistant_turn'))).toBe(
            true,
        )
        expect(assistant.receipts[0].failed).toBe(true)
    })
})
