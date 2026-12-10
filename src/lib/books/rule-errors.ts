export type BookRuleFailure = 'unsupported' | 'syntax' | 'execution' | 'limit';
export class BookRuleError extends Error {
  constructor(readonly code: BookRuleFailure, message: string) { super(message); this.name = 'BookRuleError'; }
}
