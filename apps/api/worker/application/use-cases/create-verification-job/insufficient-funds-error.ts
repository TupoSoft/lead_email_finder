export class InsufficientFundsError extends Error {
    name = InsufficientFundsError.name

    constructor(message = 'Insufficient funds') {
        super(message)
    }
}
