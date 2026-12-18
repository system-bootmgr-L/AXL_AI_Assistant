import { invoke } from '@tauri-apps/api/core'
import { unzipSync } from 'fflate'

import type { Attachment } from './session'

const TEXT = /\.(?:log(?:\.\d+)?|txt|md|json|toml|cfg|properties|yaml|yml|xml)$/i
const IMAGE = /\.(?:png|jpe?g|webp)$/i
const MAX_TEXT = 48_000

function textExcerpt(text: string) {
    return text.length > MAX_TEXT
        ? `${text.slice(0, 6_000)}\n[... omitted ...]\n${text.slice(-42_000)}`
        : text
}

async function imageData(file: File) {
    const bitmap = await createImageBitmap(file)
    try {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height))
        canvas.width = Math.max(1, Math.round(bitmap.width * scale))
        canvas.height = Math.max(1, Math.round(bitmap.height * scale))
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Image decoding is unavailable')
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        const image = canvas.toDataURL('image/jpeg', 0.72)
        if (image.length > 160_000)
            throw new Error('Image is too detailed. Crop it before attaching')
        return image
    } finally {
        bitmap.close()
    }
}

export async function readAssistantAttachment(file: File, asSkin = false): Promise<Attachment> {
    if (file.size > 15 * 1024 * 1024) throw new Error('Attachment exceeds 15 MiB')
    const name = file.name.replace(/[\r\n]/g, ' ').slice(0, 180)
    if (asSkin) {
        if (!/\.png$/i.test(name) || file.size > 230_000)
            throw new Error('Choose a Minecraft skin PNG')
        const bitmap = await createImageBitmap(file)
        const valid = bitmap.width === 64 && [32, 64].includes(bitmap.height)
        bitmap.close()
        if (!valid) throw new Error('Skin PNG must be 64×32 or 64×64 pixels')
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ''
        for (const byte of bytes) binary += String.fromCharCode(byte)
        return { name, skin: btoa(binary) }
    }
    if (IMAGE.test(name)) return { name, image: await imageData(file) }
    let text: string
    if (/\.zip$/i.test(name)) {
        let entries = 0
        let totalSize = 0
        const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
            filter: ({ name, originalSize }) => {
                if (
                    !TEXT.test(name) ||
                    originalSize > 700_000 ||
                    entries >= 10 ||
                    totalSize + originalSize > 2_000_000
                )
                    return false
                entries++
                totalSize += originalSize
                return true
            },
        })
        if (!entries) throw new Error('No supported text or log files were found in the ZIP')
        const decoder = new TextDecoder()
        text = Object.entries(files)
            .map(
                ([path, bytes]) =>
                    `[${path.split(/[\\/]/).at(-1)?.slice(0, 160)}]\n${textExcerpt(decoder.decode(bytes))}`,
            )
            .join('\n\n')
    } else if (TEXT.test(name)) {
        const front = await file.slice(0, 12_000).text()
        const tail = await file.slice(Math.max(0, file.size - 78_000)).text()
        text = file.size > 78_000 ? `${front}\n[... omitted ...]\n${tail}` : tail
    } else {
        throw new Error('Choose a log, text file, ZIP or image')
    }
    const cleaned = await invoke<string>('plugin:ai|ai_assistant_redact', {
        text: textExcerpt(text),
    })
    return { name, text: cleaned }
}
