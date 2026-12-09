export class IdempotencyConflictError extends Error {
    constructor(message: string = 'Idempotency conflict') {
        super(message)
        this.name = IdempotencyConflictError.name
    }
}
