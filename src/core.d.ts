export const core: {
  auth: { authorize(inputs: unknown, options: { signal?: AbortSignal }): Promise<any>, refresh(value: any): Promise<any> }
  models: {
    MODEL: string
    directModels(access: string, signal?: AbortSignal): Promise<Map<string, any>>
    modelAliases: Map<string, string>
    upstreamModelId(id: string): string
    catalogModelId(id: string): string
    routeOfModel(id: string): string
    isNativeOnly(): boolean
  }
  home: { messagesOf(body: any): any[], requestOf(body: any): any, directReply(options: any): Promise<Response> }
  cli: { cozeFailure(options: any): Error & { status: number } }
  tools: {
    normalizeTools(body: any): any
    createToolTag(prefix?: string, blockedTags?: Set<string> | string[]): string
    toolInstructions(options: any): string
    createToolCallParser(options: any): any
  }
  projectChat: {
    projectPrompt(messages: any[], toolOptions?: any): string
    projectDeltaPrompt(deltaMessages: any[], toolOptions?: any): string
    projectReply(options: any): Promise<Response>
    clearProjectSessions(): Promise<void>
    collectBlockedTags(messages: any[]): Set<string>
    cancelConversationMessage(options: any): Promise<void>
    resolveChatMode(override?: unknown, options?: { toolsActive?: boolean }): { name: string, value: number }
    resolveCloudToolGraceMs(override?: unknown): number
  }
}
