export async function* sseEvents(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop() || ''
      for (const block of blocks) {
        const raw = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trim()).join('\n')
        if (raw && raw !== '[DONE]') yield parse(raw)
      }
    }
    buffer += decoder.decode()
    const raw = buffer.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim()).join('\n')
    if (raw && raw !== '[DONE]') yield parse(raw)
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function parse(raw: string) {
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw Object.assign(new Error('扣子直连模型返回了无效的流式事件。', { cause: error }), { status: 502 })
  }
}

