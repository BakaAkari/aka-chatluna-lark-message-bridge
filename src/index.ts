import { Context, Schema, Session } from 'koishi'

export const name = 'aka-chatluna-lark-message-bridge'
export const inject = {
  optional: ['chatluna'],
} as const

type ImageContentPart = {
  type: 'image_url'
  image_url: {
    url: string
  }
}

type TextContentPart = {
  type: 'text'
  content: string
}

type MessageContent = string | (ImageContentPart | TextContentPart | Record<string, unknown>)[]

interface ChatLunaMessageLike {
  content?: MessageContent
  additional_kwargs?: Record<string, unknown>
}

type MessageTransformFunction = (
  session: Session,
  element: { attrs?: Record<string, unknown>; type?: string },
  message: ChatLunaMessageLike,
  model?: string,
) => Promise<boolean | void>

interface MessageTransformerLike {
  has(type: string): boolean
  intercept(type: string, transformer: MessageTransformFunction, priority?: number): () => void
}

interface ChatLunaServiceLike {
  messageTransformer?: MessageTransformerLike
}

export interface Config {
  preserveDataUrl: boolean
  preserveHttpUrl: boolean
  preserveHttpsUrl: boolean
  skipLocalhostLikeUrls: boolean
  interceptPriority: number
  debug: boolean
}

export const Config: Schema<Config> = Schema.object({
  preserveDataUrl: Schema.boolean().default(true).description('是否保留 data:image/... URL 并直接转为 ChatLuna image_url 内容。'),
  preserveHttpUrl: Schema.boolean().default(false).description('是否保留普通 http:// 图片 URL，而不是交给 ChatLuna 默认图片读取流程。'),
  preserveHttpsUrl: Schema.boolean().default(false).description('是否保留 https:// 图片 URL，而不是交给 ChatLuna 默认图片读取流程。'),
  skipLocalhostLikeUrls: Schema.boolean().default(true).description('是否跳过 localhost / 127.0.0.1 / 0.0.0.0 等仅本地可访问的 URL。'),
  interceptPriority: Schema.number().default(-100).description('消息转换拦截优先级，越小越早执行。'),
  debug: Schema.boolean().default(false).description('输出命中的图片桥接调试日志。'),
})

export function apply(ctx: Context, config: Config) {
  const logger = ctx.logger(name)
  const disposers: (() => void)[] = []

  const install = () => {
    const chatluna = (ctx as Context & { chatluna?: ChatLunaServiceLike }).chatluna
    const transformer = chatluna?.messageTransformer

    if (!transformer) {
      logger.warn('ChatLuna service is unavailable, skip message bridge installation.')
      return
    }

    let registered = 0
    for (const type of ['img', 'image']) {
      if (!transformer.has(type)) continue
      disposers.push(transformer.intercept(type, async (session, element, message, model) => {
        const src = getImageSource(element)
        if (!shouldPreserveImageUrl(src, config)) {
          return false
        }

        appendImageContent(message, src)
        if (config.debug) {
          logger.info(
            'bridged image input type=%s model=%s user=%s src=%s',
            type,
            model || '-',
            session.userId || '-',
            summarizeSource(src),
          )
        }
        return true
      }, config.interceptPriority))
      registered += 1
    }

    if (!registered) {
      logger.warn('ChatLuna messageTransformer has no img/image transformer to intercept.')
      return
    }

    logger.info(
      'enabled, preserve=data:%s http:%s https:%s, skipLocalhost=%s, registrations=%s',
      boolLabel(config.preserveDataUrl),
      boolLabel(config.preserveHttpUrl),
      boolLabel(config.preserveHttpsUrl),
      boolLabel(config.skipLocalhostLikeUrls),
      registered,
    )
  }

  ctx.on('ready', install)
  ctx.on('dispose', () => {
    while (disposers.length) {
      const dispose = disposers.pop()
      dispose?.()
    }
  })
}

function getImageSource(element: { attrs?: Record<string, unknown> }) {
  const attrs = element.attrs || {}
  const candidates = [attrs.src, attrs.url]
  return candidates.find((value): value is string => typeof value === 'string' && value.length > 0)
}

function shouldPreserveImageUrl(src: string | undefined, config: Config) {
  if (!src) return false
  if (src.startsWith('data:image/')) {
    return config.preserveDataUrl
  }
  if (src.startsWith('https://')) {
    return config.preserveHttpsUrl && !isLocalhostLikeUrl(src, config.skipLocalhostLikeUrls)
  }
  if (src.startsWith('http://')) {
    return config.preserveHttpUrl && !isLocalhostLikeUrl(src, config.skipLocalhostLikeUrls)
  }
  return false
}

function appendImageContent(message: ChatLunaMessageLike, src: string) {
  const imagePart: ImageContentPart = {
    type: 'image_url',
    image_url: { url: src },
  }

  if (Array.isArray(message.content)) {
    message.content.push(imagePart)
    return
  }

  if (typeof message.content === 'string' && message.content.length > 0) {
    message.content = [
      {
        type: 'text',
        content: message.content,
      },
      imagePart,
    ]
    return
  }

  message.content = [imagePart]
}

function isLocalhostLikeUrl(src: string, enabled: boolean) {
  if (!enabled) return false

  try {
    const url = new URL(src)
    return ['127.0.0.1', '0.0.0.0', 'localhost', '::1'].includes(url.hostname)
  } catch {
    return false
  }
}

function summarizeSource(src: string) {
  return src.length > 120 ? `${src.slice(0, 117)}...` : src
}

function boolLabel(value: boolean) {
  return value ? 'on' : 'off'
}
