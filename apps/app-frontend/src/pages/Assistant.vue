<script setup lang="ts">
import { SparklesIcon } from '@modrinth/assets'
import { Checkbox, useVIntl } from '@modrinth/ui'
import { renderString } from '@modrinth/utils'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { computed, nextTick, onMounted, ref, watch } from 'vue'

import { readAssistantAttachment } from '@/assistant/attachments'
import { chinese, messages } from '@/assistant/messages'
import {
    assistant,
    clearAssistant,
    listAssistantInstances,
    resolveAssistantReview,
    runAssistant,
    stopAssistant,
    type Attachment,
    type Candidate,
    type Instance,
    type Receipt,
    type VisibleMessage,
} from '@/assistant/session'
import {
    getAIState,
    sharedAIState,
    setAIProviderKey,
    updateAIModel,
    updateAIProvider,
    updateAISettings,
} from '@/helpers/ai'

const props = defineProps<{ detached?: boolean }>()
const { formatMessage } = useVIntl()
const prefsKey = 'axolotl.assistant.preferences'
const defaultPrefs = {
    instanceId: '',
    model: '',
    language: 'launcher',
    sendKey: 'Enter',
    lineKey: 'Either',
    openKey: 'Control',
    allowPreview: false,
    allowRemove: false,
    shareLogs: false,
    detached: false,
}
function loadPrefs() {
    try {
        return {
            ...defaultPrefs,
            ...JSON.parse(localStorage.getItem(prefsKey) ?? '{}'),
        } as typeof defaultPrefs
    } catch {
        return { ...defaultPrefs }
    }
}
const prefs = ref(loadPrefs())
watch(
    prefs,
    (value) => {
        try {
            localStorage.setItem(prefsKey, JSON.stringify(value))
        } catch {
            /* session preferences still apply */
        }
    },
    { deep: true },
)
function label(key: keyof typeof messages) {
    if (prefs.value.language === 'zh-CN')
        return chinese(messages[key].id) ?? messages[key].defaultMessage
    if (prefs.value.language === 'en-US') return messages[key].defaultMessage
    return formatMessage(messages[key])
}

const loading = ref(true)
const saving = ref(false)
const apiKey = ref('')
const settings = ref(false)
const localError = ref('')
const instances = ref<Instance[]>([])
const draft = ref('')
const attachments = ref<Attachment[]>([])
const fileInput = ref<HTMLInputElement>()
const skinInput = ref<HTMLInputElement>()
const composer = ref<HTMLTextAreaElement>()
const conversation = ref<HTMLElement>()
const copied = ref<number>()
const explicitModel = computed(() => {
    const providers = sharedAIState.value?.providers ?? []
    return providers.flatMap((provider) =>
        provider.enabled
            ? provider.models
                  .filter((model) => model.enabled)
                  .map((model) => ({
                      id: JSON.stringify([provider.provider_id, model.id]),
                      providerId: provider.provider_id,
                      modelId: model.id,
                      text: `${provider.custom_name || provider.provider_id} / ${model.name || model.id}`,
                      image:
                          provider.protocol === 'openai' &&
                          !['chatgpt', 'githubcopilot'].includes(provider.provider_id),
                  }))
            : [],
    )
})
const selectedModel = computed(
    () =>
        explicitModel.value.find(({ id }) => id === prefs.value.model) ??
        explicitModel.value.find(
            ({ providerId, modelId }) => providerId === 'deepseek' && modelId === 'deepseek-flash',
        ) ??
        explicitModel.value.find(({ providerId }) => providerId === 'deepseek') ??
        explicitModel.value[0],
)
watch(selectedModel, (model) => {
    if (model) prefs.value.model = model.id
})
const deepseek = computed(() =>
    sharedAIState.value?.providers.find(({ provider_id }) => provider_id === 'deepseek'),
)
const needsKey = computed(
    () =>
        !loading.value &&
        !!sharedAIState.value &&
        !deepseek.value?.has_api_key &&
        !selectedModel.value,
)
const ready = computed(() => Boolean(selectedModel.value && sharedAIState.value?.settings.enabled))
const hasDraft = computed(() => draft.value.trim().length > 0 || attachments.value.length > 0)

async function refreshInstances() {
    try {
        instances.value = await listAssistantInstances()
        if (
            prefs.value.instanceId &&
            !instances.value.some(({ instance_id }) => instance_id === prefs.value.instanceId)
        ) {
            prefs.value.instanceId = ''
        }
    } catch (error) {
        localError.value = String(error)
    }
}

async function openWindow() {
    try {
        await invoke('plugin:ai|ai_assistant_window')
    } catch (error) {
        prefs.value.detached = false
        localError.value = String(error)
    }
}

async function load() {
    loading.value = true
    try {
        await Promise.all([getAIState(), refreshInstances()])
    } catch (error) {
        localError.value = String(error)
    } finally {
        loading.value = false
    }
    if (!props.detached && prefs.value.detached && !assistant.running) await openWindow()
}
onMounted(load)

async function configureDeepSeek() {
    const key = apiKey.value.trim()
    if (!key) return
    saving.value = true
    localError.value = ''
    try {
        await setAIProviderKey('deepseek', key)
        apiKey.value = ''
        await updateAIProvider({
            provider_id: 'deepseek',
            custom_name: null,
            enabled: true,
            endpoint: deepseek.value?.endpoint || 'https://api.deepseek.com',
            settings: deepseek.value?.settings ?? {},
        })
        await updateAIModel({
            provider_id: 'deepseek',
            model_id: 'deepseek-flash',
            display_name: 'DeepSeek Flash',
            enabled: true,
        })
        await updateAISettings(true)
        await getAIState()
        prefs.value.model = JSON.stringify(['deepseek', 'deepseek-flash'])
    } catch (error) {
        localError.value = String(error)
    } finally {
        saving.value = false
    }
}

async function enable() {
    try {
        await updateAISettings(true)
    } catch (error) {
        localError.value = String(error)
    }
}

async function send(resume = false) {
    const model = selectedModel.value
    if (!ready.value || !model || assistant.running || (!resume && !hasDraft.value)) return
    const continues =
        !attachments.value.length &&
        (assistant.paused || assistant.stopped || assistant.error) &&
        /^(?:继续|继续操作|你继续操作|请继续|continue|resume)[。！!. ]*$/i.test(draft.value.trim())
    const files = resume || continues ? [] : attachments.value
    const text = resume || continues ? null : draft.value.trim()
    if (!resume) {
        draft.value = ''
        attachments.value = []
    }
    const options = {
        instanceId: prefs.value.instanceId || null,
        allowPreview: prefs.value.allowPreview,
        allowRemove: prefs.value.allowRemove,
        shareLogs: prefs.value.shareLogs,
    }
    localError.value = ''
    await runAssistant(
        text,
        files,
        model,
        options,
        prefs.value.language === 'launcher'
            ? document.documentElement.lang || navigator.language
            : prefs.value.language,
    )
    await refreshInstances()
}

async function pickFiles(event: Event, asSkin = false) {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    localError.value = ''
    for (const file of files.slice(0, Math.max(0, 4 - attachments.value.length))) {
        if (!asSkin && /\.(?:png|jpe?g|webp)$/i.test(file.name) && !selectedModel.value?.image) {
            localError.value = label('vision')
            continue
        }
        try {
            const attachment = await readAssistantAttachment(file, asSkin)
            if (attachment.image && attachments.value.filter(({ image }) => image).length >= 2)
                break
            attachments.value = [
                ...attachments.value.filter(({ name }) => name !== attachment.name),
                attachment,
            ]
        } catch (error) {
            localError.value = String(error)
        }
    }
}

const shortcuts = ['Enter', 'Shift+Enter', 'Ctrl+Enter', 'Alt+Enter', 'Meta+Enter']
function onEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
    const modifiers = [
        event.shiftKey && 'Shift',
        event.ctrlKey && 'Ctrl',
        event.altKey && 'Alt',
        event.metaKey && 'Meta',
    ].filter(Boolean)
    const shortcut = [...modifiers, 'Enter'].join('+')
    if (shortcut === prefs.value.sendKey) {
        event.preventDefault()
        if (!event.repeat) void send()
    } else if (
        shortcut === prefs.value.lineKey ||
        (prefs.value.lineKey === 'Either' && ['Shift+Enter', 'Ctrl+Enter'].includes(shortcut))
    ) {
        event.preventDefault()
        const field = composer.value
        if (field && draft.value.length < 12_000) {
            const position = field.selectionStart
            draft.value =
                `${draft.value.slice(0, position)}\n${draft.value.slice(field.selectionEnd)}`.slice(
                    0,
                    12_000,
                )
            void nextTick(() => field.setSelectionRange(position + 1, position + 1))
        }
    } else {
        event.preventDefault()
    }
}

function safeUrl(input: string) {
    try {
        const url = new URL(input)
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
            return url.href
    } catch {
        /* relative URLs do not leave the launcher */
    }
}
function markdown(content: string) {
    const template = document.createElement('template')
    template.innerHTML = renderString(content)
    const allowed = new Set([
        'A',
        'P',
        'BR',
        'STRONG',
        'B',
        'EM',
        'I',
        'S',
        'CODE',
        'PRE',
        'KBD',
        'BLOCKQUOTE',
        'UL',
        'OL',
        'LI',
        'H1',
        'H2',
        'H3',
        'H4',
        'H5',
        'H6',
        'HR',
        'TABLE',
        'THEAD',
        'TBODY',
        'TR',
        'TH',
        'TD',
        'DIV',
        'SPAN',
    ])
    for (const node of Array.from(template.content.querySelectorAll('*'))) {
        if (!allowed.has(node.tagName)) {
            node.remove()
            continue
        }
        const target = node.tagName === 'A' ? safeUrl(node.getAttribute('href') ?? '') : undefined
        for (const attribute of Array.from(node.attributes)) node.removeAttribute(attribute.name)
        if (target) node.setAttribute('href', target)
    }
    return template.innerHTML
}
function handleLink(event: MouseEvent) {
    if (!(event.target instanceof Element)) return
    const anchor = event.target.closest('a')
    if (!anchor) return
    event.preventDefault()
    event.stopPropagation()
    if (
        event.detail !== 0 &&
        prefs.value.openKey !== 'None' &&
        !event.getModifierState(prefs.value.openKey)
    )
        return
    const url = safeUrl(anchor.getAttribute('href') ?? '')
    if (url)
        void openUrl(url).catch((error) => {
            localError.value = String(error)
        })
}
async function copy(text: string, index: number) {
    try {
        await navigator.clipboard.writeText(text)
        copied.value = index
    } catch (error) {
        localError.value = String(error)
    }
}

const conversationTurns = computed(() => {
    const turns = new Map<
        number,
        {
            messages: { message: VisibleMessage; index: number }[]
            receipts: Receipt[]
            candidates: Map<string, Candidate>
        }
    >()
    let start = 0
    for (const [index, message] of assistant.messages.entries()) {
        if (message.role === 'user' || index === 0) {
            start = index
            turns.set(start, { messages: [], receipts: [], candidates: new Map() })
        }
        turns.get(start)!.messages.push({ message, index })
    }
    for (const receipt of assistant.receipts) {
        const turn = turns.get(receipt.turnStart)
        if (!turn) continue
        turn.receipts.push(receipt)
        for (const candidate of receipt.candidates) turn.candidates.set(candidate.url, candidate)
    }
    return [...turns.entries()]
})

watch(
    () => [
        assistant.messages.length,
        assistant.streaming,
        assistant.review,
        assistant.receipts.length,
    ],
    async () => {
        const area = conversation.value
        if (!area || area.scrollHeight - area.scrollTop - area.clientHeight > 110) return
        await nextTick()
        area.scrollTop = area.scrollHeight
    },
    { flush: 'pre' },
)
</script>

<template>
    <section class="assistant-page" :class="{ detached }">
        <header class="assistant-header">
            <div>
                <h1><SparklesIcon /> {{ label('title') }}</h1>
                <p>{{ label('intro') }}</p>
            </div>
            <div class="actions">
                <button
                    type="button"
                    :disabled="assistant.running"
                    :aria-expanded="settings"
                    aria-controls="assistant-settings"
                    @click="settings = !settings"
                >
                    {{ label('settings') }}
                </button>
                <button type="button" :disabled="assistant.running" @click="clearAssistant">
                    {{ label('clear') }}
                </button>
            </div>
        </header>

        <section
            v-show="settings"
            id="assistant-settings"
            class="assistant-settings"
            :aria-label="label('settings')"
        >
            <div class="settings-grid">
                <label>
                    {{ label('provider') }}
                    <select v-model="prefs.model" :disabled="assistant.running">
                        <option v-for="model in explicitModel" :key="model.id" :value="model.id">
                            {{ model.text }}
                        </option>
                    </select>
                </label>
                <label>
                    {{ label('language') }}
                    <select v-model="prefs.language">
                        <option value="launcher">{{ label('inherit') }}</option>
                        <option value="zh-CN">简体中文</option>
                        <option value="en-US">English</option>
                    </select>
                </label>
                <label>
                    {{ label('sendKey') }}
                    <select v-model="prefs.sendKey">
                        <option
                            v-for="key in shortcuts"
                            :key="key"
                            :disabled="
                                key === prefs.lineKey ||
                                (prefs.lineKey === 'Either' &&
                                    ['Shift+Enter', 'Ctrl+Enter'].includes(key))
                            "
                        >
                            {{ key }}
                        </option>
                    </select>
                </label>
                <label>
                    {{ label('lineKey') }}
                    <select v-model="prefs.lineKey">
                        <option
                            value="Either"
                            :disabled="['Shift+Enter', 'Ctrl+Enter'].includes(prefs.sendKey)"
                        >
                            Shift / Ctrl + Enter
                        </option>
                        <option
                            v-for="key in shortcuts"
                            :key="key"
                            :disabled="key === prefs.sendKey"
                        >
                            {{ key }}
                        </option>
                    </select>
                </label>
                <label>
                    {{ label('openKey') }}
                    <select v-model="prefs.openKey">
                        <option value="Control">Ctrl</option>
                        <option value="Shift">Shift</option>
                        <option value="Alt">Alt</option>
                        <option value="Meta">Meta</option>
                        <option value="None">Click</option>
                    </select>
                </label>
            </div>
            <fieldset class="settings-checkboxes" :disabled="assistant.running">
                <Checkbox v-model="prefs.allowPreview" :label="label('preview')" />
                <Checkbox v-model="prefs.allowRemove" :label="label('remove')" />
                <Checkbox v-model="prefs.shareLogs" :label="label('share')" />
                <Checkbox
                    v-if="!detached"
                    v-model="prefs.detached"
                    :label="label('detach')"
                    @update:model-value="(enabled) => enabled && openWindow()"
                />
            </fieldset>
            <div v-if="!detached" class="actions">
                <RouterLink to="/settings?category=ai">{{ label('advanced') }}</RouterLink>
                <RouterLink to="/lab/skin-editor">{{ label('skinEditor') }}</RouterLink>
            </div>
        </section>

        <div v-show="!settings" class="assistant-chat">
            <form v-if="needsKey" class="setup" @submit.prevent="configureDeepSeek">
                <div>
                    <strong>{{ label('setup') }}</strong>
                    <p>{{ label('keyHelp') }}</p>
                </div>
                <div class="actions">
                    <input
                        v-model="apiKey"
                        type="password"
                        :aria-label="label('key')"
                        :placeholder="label('key')"
                        autocomplete="off"
                    />
                    <button type="submit" class="primary" :disabled="!apiKey.trim() || saving">
                        {{ label('save') }}
                    </button>
                    <RouterLink v-if="!detached" to="/settings?category=ai">{{
                        label('advanced')
                    }}</RouterLink>
                </div>
            </form>
            <div v-else-if="!ready && !loading" class="setup">
                <span>{{ label('disabled') }}</span>
                <button v-if="selectedModel" class="primary" type="button" @click="enable">
                    {{ label('enable') }}
                </button>
                <RouterLink v-else-if="!detached" to="/settings?category=ai">{{
                    label('advanced')
                }}</RouterLink>
            </div>

            <div v-if="prefs.detached && !detached" class="window-mode">
                <p>{{ label('windowMode') }}</p>
                <button class="primary" type="button" @click="openWindow">
                    {{ label('openWindow') }}
                </button>
            </div>
            <template v-else>
                <div class="instance-row">
                    <label for="assistant-instance">{{ label('instance') }}</label>
                    <select
                        id="assistant-instance"
                        v-model="prefs.instanceId"
                        :disabled="assistant.running"
                    >
                        <option value="">{{ label('none') }}</option>
                        <option
                            v-for="instance in instances"
                            :key="instance.instance_id"
                            :value="instance.instance_id"
                        >
                            {{ instance.name }} · {{ instance.game_version }} /
                            {{ instance.loader }}
                        </option>
                    </select>
                    <button type="button" :disabled="assistant.running" @click="refreshInstances">
                        {{ label('refresh') }}
                    </button>
                    <span class="status" aria-live="polite">{{
                        assistant.running ? label('running') : label('ready')
                    }}</span>
                </div>

                <div
                    ref="conversation"
                    class="conversation"
                    :aria-label="label('title')"
                    @click.capture="handleLink"
                >
                    <p v-if="!assistant.messages.length" class="empty">{{ label('empty') }}</p>
                    <template v-for="([start, turn], turnIndex) in conversationTurns" :key="start">
                        <article
                            v-for="{ message, index } in turn.messages"
                            :key="index"
                            class="bubble"
                            :class="`bubble--${message.role}`"
                        >
                            <div class="bubble-heading">
                                <strong>{{
                                    label(message.role === 'user' ? 'user' : 'title')
                                }}</strong>
                                <button
                                    v-if="message.role === 'assistant'"
                                    type="button"
                                    @click="copy(message.content, index)"
                                >
                                    {{ label(copied === index ? 'copied' : 'copy') }}
                                </button>
                            </div>
                            <div v-if="message.role === 'user'" class="plain">
                                {{ message.content }}
                            </div>
                            <div v-else class="markdown" v-html="markdown(message.content)" />
                            <ul v-if="message.files?.length" class="files">
                                <li v-for="file in message.files" :key="file">{{ file }}</li>
                            </ul>
                        </article>
                        <article
                            v-if="turnIndex === conversationTurns.length - 1 && assistant.streaming"
                            class="bubble bubble--assistant"
                        >
                            <strong>{{ label('title') }}</strong>
                            <div class="plain">{{ assistant.streaming }}</div>
                        </article>
                        <details v-if="turn.receipts.length" class="turn-details">
                            <summary>
                                {{ label('records') }} ({{ turn.receipts.length }})
                                <span v-if="turn.candidates.size">
                                    · {{ label('candidates') }} ({{ turn.candidates.size }})
                                </span>
                            </summary>
                            <section v-if="turn.candidates.size" class="candidates">
                                <strong>{{ label('candidates') }}</strong>
                                <p>{{ label('linkHelp') }}</p>
                                <ul>
                                    <li
                                        v-for="candidate in [...turn.candidates.values()].slice(
                                            -24,
                                        )"
                                        :key="candidate.url"
                                    >
                                        <a :href="safeUrl(candidate.url)">{{ candidate.title }}</a>
                                        <span> · {{ candidate.source }}</span>
                                    </li>
                                </ul>
                            </section>
                            <div
                                v-for="(receipt, index) in turn.receipts"
                                :key="index"
                                class="receipt"
                            >
                                <details>
                                    <summary>
                                        {{ receipt.name }}
                                        <span v-if="receipt.failed">{{ label('failed') }}</span>
                                    </summary>
                                    <pre class="tool-data">{{
                                        JSON.stringify(receipt.value, null, 2)
                                    }}</pre>
                                </details>
                            </div>
                        </details>
                    </template>
                </div>

                <div v-if="assistant.review" class="review" role="alert">
                    <strong>{{ label('review') }}</strong>
                    <p class="review-operation">{{ assistant.review.name }}</p>
                    <pre class="tool-data" tabindex="0">{{
                        JSON.stringify(assistant.review.preview ?? assistant.review.args, null, 2)
                    }}</pre>
                    <div class="actions">
                        <button type="button" class="primary" @click="resolveAssistantReview(true)">
                            {{ label('approve') }}
                        </button>
                        <button type="button" @click="resolveAssistantReview(false)">
                            {{ label('decline') }}
                        </button>
                    </div>
                </div>
                <p v-if="assistant.paused" class="notice">{{ label('paused') }}</p>
                <p v-if="assistant.stopped" class="notice">{{ label('stopped') }}</p>
                <p v-if="localError || assistant.error" role="alert" class="error">
                    {{ localError || assistant.error }}
                </p>

                <form class="composer" @submit.prevent="send()">
                    <ul v-if="attachments.length" class="attachments">
                        <li v-for="(file, index) in attachments" :key="file.name">
                            <span>{{ file.name }}</span>
                            <button
                                type="button"
                                :aria-label="label('removeFile')"
                                @click="attachments.splice(index, 1)"
                            >
                                ×
                            </button>
                        </li>
                    </ul>
                    <p v-if="attachments.length" class="notice">{{ label('attached') }}</p>
                    <textarea
                        ref="composer"
                        v-model="draft"
                        :placeholder="label('placeholder')"
                        :aria-label="label('placeholder')"
                        :disabled="!ready"
                        maxlength="12000"
                        rows="3"
                        @keydown="onEnter"
                    />
                    <div class="actions composer-actions">
                        <input
                            ref="fileInput"
                            type="file"
                            multiple
                            hidden
                            accept=".log,.txt,.md,.json,.toml,.cfg,.properties,.yaml,.yml,.xml,.zip,.png,.jpg,.jpeg,.webp"
                            @change="pickFiles($event)"
                        />
                        <input
                            ref="skinInput"
                            type="file"
                            hidden
                            accept=".png"
                            @change="pickFiles($event, true)"
                        />
                        <button
                            type="button"
                            :disabled="!ready || assistant.running"
                            @click="fileInput?.click()"
                        >
                            {{ label('attach') }}
                        </button>
                        <button
                            type="button"
                            :disabled="!ready || assistant.running"
                            @click="skinInput?.click()"
                        >
                            {{ label('skin') }}
                        </button>
                        <button
                            v-if="assistant.running"
                            type="button"
                            class="push"
                            @click="stopAssistant"
                        >
                            {{ label('stop') }}
                        </button>
                        <button
                            v-else-if="assistant.paused || assistant.stopped || assistant.error"
                            type="button"
                            class="push"
                            :disabled="!ready"
                            @click="send(true)"
                        >
                            {{ label('continue') }}
                        </button>
                        <button
                            type="submit"
                            class="primary"
                            :class="{
                                push:
                                    !assistant.running &&
                                    !assistant.paused &&
                                    !assistant.stopped &&
                                    !assistant.error,
                            }"
                            :disabled="!ready || assistant.running || !hasDraft"
                        >
                            {{ label('send') }} <kbd>{{ prefs.sendKey }}</kbd>
                        </button>
                    </div>
                </form>
            </template>
        </div>
    </section>
</template>

<style scoped>
.assistant-page {
    width: min(100%, 76rem);
    min-height: 32rem;
    height: calc(100dvh - var(--top-bar-height, 3.25rem) - 1.5rem);
    margin: 0 auto;
    padding: 1rem 1.4rem;
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    box-sizing: border-box;
    color: var(--color-base);
    color-scheme: light;
}
:global(.dark-mode) .assistant-page,
:global(.dark) .assistant-page,
:global(.oled-mode) .assistant-page {
    color-scheme: dark;
}
.assistant-page.detached {
    height: 100dvh;
    background: var(--surface-1);
}
.assistant-chat {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    gap: 0.8rem;
    min-height: 0;
}
.assistant-header,
.bubble-heading,
.actions,
.instance-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex-wrap: wrap;
}
.assistant-header,
.bubble-heading {
    justify-content: space-between;
}
h1 {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    font-size: 1.5rem;
    margin: 0;
    color: var(--color-contrast);
}
h1 svg {
    width: 1.25rem;
    height: 1.25rem;
    color: var(--color-brand);
}
.assistant-header p,
.setup p,
.candidates p {
    margin: 0.2rem 0 0;
}
button:not([role='checkbox']),
select,
input[type='password'],
textarea {
    border: 1px solid var(--surface-4);
    border-radius: 0.55rem;
    padding: 0.43rem 0.65rem;
    color: var(--color-contrast);
    background: var(--surface-3);
}
select {
    min-width: 0;
    max-width: 100%;
}
select option {
    background: var(--surface-3-opaque, var(--surface-3));
    color: var(--color-contrast);
}
button:not([role='checkbox']) {
    cursor: pointer;
    font-weight: 600;
}
button:not([role='checkbox']):hover:not(:disabled) {
    border-color: var(--color-brand);
}
button:not([role='checkbox']):disabled {
    opacity: 0.55;
    cursor: default;
}
button:focus-visible,
select:focus-visible,
input[type='password']:focus-visible,
textarea:focus-visible {
    outline: 2px solid var(--color-brand);
    outline-offset: 2px;
}
button.primary {
    background: var(--color-brand);
    border-color: var(--color-brand);
    color: var(--color-accent-contrast);
}
button kbd {
    margin-left: 0.25rem;
    font-size: 0.72em;
    opacity: 0.8;
}
.status,
.push {
    margin-left: auto;
}
.assistant-settings,
.setup,
.review,
.composer,
.window-mode {
    background: var(--surface-2);
    border: 1px solid var(--surface-4);
    border-radius: 0.8rem;
    padding: 0.75rem;
}
.assistant-settings {
    flex: 1 1 0;
    min-height: 0;
    overflow-y: auto;
    padding: clamp(0.75rem, 2vw, 1.35rem);
}
.assistant-chat > :not(.conversation) {
    flex-shrink: 0;
}
.setup {
    display: grid;
    gap: 0.6rem;
}
.settings-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
    gap: 0.75rem;
}
.settings-grid label {
    display: grid;
    gap: 0.25rem;
}
.settings-checkboxes {
    display: grid;
    gap: 0.65rem;
    min-width: 0;
    margin: 1rem 0;
    padding: 1rem 0;
    border: 0;
    border-block: 1px solid var(--surface-4);
}
.settings-checkboxes .checkbox-outer {
    min-height: 1.75rem;
}
.conversation {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    flex: 1 1 auto;
    min-height: 7rem;
    overflow-y: auto;
    padding: 0.25rem 0.45rem;
    user-select: text;
}
.empty {
    color: var(--color-base);
    margin: auto;
    text-align: center;
}
.bubble,
.turn-details {
    border-radius: 0.75rem;
    padding: 0.75rem 0.9rem;
    user-select: text;
    overflow-wrap: anywhere;
    min-width: 0;
}
.bubble {
    flex: 0 0 auto;
    width: fit-content;
    max-width: min(95%, 55rem);
    padding: 0.55rem 0.75rem;
    line-height: 1.45;
    color: var(--color-contrast);
}
.bubble--user {
    align-self: flex-end;
    background: color-mix(in srgb, var(--color-blue) 16%, var(--surface-3));
}
.bubble--assistant {
    align-self: flex-start;
    background: var(--surface-3);
}
.bubble-heading button {
    padding: 0.25rem 0.45rem;
    font-size: 0.8em;
}
.plain {
    white-space: pre-wrap;
}
.markdown :deep(pre),
.tool-data {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 15rem;
    overflow: auto;
}
.tool-data {
    background: var(--surface-3-opaque, var(--surface-3));
    color: var(--color-contrast);
    border: 1px solid var(--surface-4);
    border-radius: 0.55rem;
    padding: 0.6rem 0.75rem;
    margin: 0.35rem 0;
}
.markdown :deep(a),
.candidates a,
.assistant-settings a,
.setup a {
    color: var(--color-link);
    text-decoration: underline;
}
.markdown :deep(ul),
.candidates ul {
    padding-left: 1.1rem;
    list-style-type: disc;
}
.markdown :deep(ol) {
    padding-left: 1.1rem;
    list-style-type: decimal;
}
.markdown :deep(p) {
    margin: 0.35rem 0;
}
.markdown :deep(> :first-child) {
    margin-top: 0;
}
.markdown :deep(> :last-child) {
    margin-bottom: 0;
}
.markdown :deep(table) {
    border-collapse: collapse;
}
.markdown :deep(td),
.markdown :deep(th) {
    border: 1px solid var(--surface-4);
    padding: 0.25rem;
}
.turn-details {
    background: var(--surface-2);
    align-self: flex-start;
    max-width: 100%;
    padding: 0.35rem 0.75rem;
    font-size: 0.9em;
}
.candidates {
    margin-block: 0.55rem;
}
.receipt {
    padding: 0.25rem 0;
}
summary {
    cursor: pointer;
}
.review-operation {
    color: var(--color-contrast);
    margin: 0.3rem 0 0;
    overflow-wrap: anywhere;
}
.review .tool-data {
    max-height: 8rem;
}
.composer {
    display: grid;
    gap: 0.45rem;
}
textarea {
    resize: vertical;
    min-height: 3rem;
    max-height: 10rem;
    user-select: text;
    width: 100%;
}
textarea::placeholder,
input[type='password']::placeholder {
    color: var(--color-base);
    opacity: 1;
}
.attachments,
.files {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    padding: 0;
    margin: 0;
    list-style: none;
}
.attachments li {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    overflow-wrap: anywhere;
}
.notice,
.error {
    margin: 0;
    font-size: 0.9em;
}
.error {
    color: var(--color-red);
    overflow-wrap: anywhere;
    max-height: 6rem;
    overflow: auto;
}
@media (max-width: 650px) {
    .assistant-page {
        padding: 0.75rem;
    }
    .status {
        margin-left: 0;
    }
}
</style>
