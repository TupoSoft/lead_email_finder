export class IdempotencyConflictError extends Error {
    constructor(message: string = 'Conflict') {
        super(message)
    }
}
