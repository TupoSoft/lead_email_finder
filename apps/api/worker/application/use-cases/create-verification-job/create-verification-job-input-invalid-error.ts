export class CreateVerificationJobInputInvalidError extends Error {
    constructor(message = 'Invalid verification job input') {
        super(message)
        this.name = CreateVerificationJobInputInvalidError.name
    }
}
