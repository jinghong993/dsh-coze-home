
export const core: {
  auth: { authorize(inputs: unknown, options: { signal?: AbortSignal }): Promise<any>, refresh(value: any): Promise<any> }
  models: { MODEL: string, directModels(access: string, signal?: AbortSignal): Promise<Map<string, any>> }
  home: { messagesOf(body: any): any[], directReply(options: any): Promise<Response> }
  cli: { cozeFailure(options: any): Error & { status: number } }
}
