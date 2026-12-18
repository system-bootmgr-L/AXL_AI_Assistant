import { defineMessages } from '@modrinth/ui'

import chineseCatalog from '@/locales/zh-CN/index.json'

export const messages = defineMessages({
    title: { id: 'app.assistant.title', defaultMessage: 'AI Assistant' },
    settings: { id: 'app.assistant.settings', defaultMessage: 'AI settings' },
    setup: { id: 'app.assistant.setup', defaultMessage: 'Connect DeepSeek' },
    intro: {
        id: 'app.assistant.intro',
        defaultMessage:
            'Install Minecraft content, create instances, or diagnose a launch problem.',
    },
    key: { id: 'app.assistant.key', defaultMessage: 'DeepSeek API key' },
    keyHelp: {
        id: 'app.assistant.key-help',
        defaultMessage:
            'Enter your key to use the default model. Axolotl stores it in your system credential store.',
    },
    save: { id: 'app.assistant.save', defaultMessage: 'Save and enable' },
    advanced: { id: 'app.assistant.advanced', defaultMessage: 'Manage AI providers' },
    provider: { id: 'app.assistant.provider', defaultMessage: 'Model' },
    disabled: {
        id: 'app.assistant.disabled',
        defaultMessage: 'Enable AI and a model in AI settings.',
    },
    enable: { id: 'app.assistant.enable', defaultMessage: 'Enable AI' },
    instance: { id: 'app.assistant.instance', defaultMessage: 'Target instance' },
    none: { id: 'app.assistant.none', defaultMessage: 'No instance selected' },
    refresh: { id: 'app.assistant.refresh', defaultMessage: 'Refresh instance list' },
    clear: { id: 'app.assistant.clear', defaultMessage: 'Clear chat' },
    empty: {
        id: 'app.assistant.empty',
        defaultMessage: 'Describe what you want to install or paste an error message.',
    },
    placeholder: { id: 'app.assistant.placeholder', defaultMessage: 'Message the assistant' },
    user: { id: 'app.assistant.user', defaultMessage: 'You' },
    attach: { id: 'app.assistant.attach', defaultMessage: 'Attach files' },
    skin: { id: 'app.assistant.skin', defaultMessage: 'Attach skin PNG' },
    send: { id: 'app.assistant.send', defaultMessage: 'Send' },
    stop: { id: 'app.assistant.stop', defaultMessage: 'Stop' },
    continue: { id: 'app.assistant.continue', defaultMessage: 'Continue task' },
    paused: {
        id: 'app.assistant.paused',
        defaultMessage: 'The work is paused. Continue to resume from the execution record.',
    },
    stopped: {
        id: 'app.assistant.stopped',
        defaultMessage: 'Stopped sending requests. Already queued downloads may continue.',
    },
    running: { id: 'app.assistant.running', defaultMessage: 'Working…' },
    records: { id: 'app.assistant.records', defaultMessage: 'Execution record' },
    failed: { id: 'app.assistant.failed', defaultMessage: 'Failed' },
    candidates: { id: 'app.assistant.candidates', defaultMessage: 'Project candidates' },
    copy: { id: 'app.assistant.copy', defaultMessage: 'Copy reply' },
    copied: { id: 'app.assistant.copied', defaultMessage: 'Copied' },
    review: { id: 'app.assistant.review', defaultMessage: 'Confirm this action' },
    approve: { id: 'app.assistant.approve', defaultMessage: 'Approve' },
    decline: { id: 'app.assistant.decline', defaultMessage: 'Decline' },
    preview: { id: 'app.assistant.preview', defaultMessage: 'Allow beta and alpha releases' },
    remove: {
        id: 'app.assistant.remove',
        defaultMessage: 'Allow AI to delete or disable content, and delete instances',
    },
    share: {
        id: 'app.assistant.share',
        defaultMessage: 'Send redacted logs from the selected instance',
    },
    language: { id: 'app.assistant.language', defaultMessage: 'Assistant display language' },
    inherit: { id: 'app.assistant.inherit', defaultMessage: 'Follow launcher language' },
    sendKey: { id: 'app.assistant.send-key', defaultMessage: 'Send shortcut' },
    lineKey: { id: 'app.assistant.line-key', defaultMessage: 'Newline shortcut' },
    openKey: { id: 'app.assistant.open-key', defaultMessage: 'Open links with' },
    detach: { id: 'app.assistant.detach', defaultMessage: 'Open assistant in its own window' },
    openWindow: { id: 'app.assistant.open-window', defaultMessage: 'Open AI window' },
    skinEditor: { id: 'app.assistant.skin-editor', defaultMessage: 'Open built-in skin editor' },
    removeFile: { id: 'app.assistant.remove-file', defaultMessage: 'Remove attachment' },
    attached: {
        id: 'app.assistant.attached',
        defaultMessage:
            'Attachments will be shared with the selected model when sent. Skin files stay local until you approve applying them.',
    },
    vision: {
        id: 'app.assistant.vision',
        defaultMessage: 'Select an OpenAI-compatible model with image input to attach screenshots.',
    },
    ready: { id: 'app.assistant.ready', defaultMessage: 'Ready' },
    linkHelp: {
        id: 'app.assistant.link-help',
        defaultMessage:
            'Hold the configured key while clicking a link. Keyboard users can focus a link and press Enter.',
    },
    waiting: { id: 'app.assistant.waiting', defaultMessage: 'Waiting for your confirmation' },
    windowMode: { id: 'app.assistant.window-mode', defaultMessage: 'Window mode is enabled.' },
})

export const chinese = (id: string) => chineseCatalog[id as keyof typeof chineseCatalog]?.message
