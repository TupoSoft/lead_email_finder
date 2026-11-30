export interface IdempotencyKeyRow {
    user_id: string
    scope: string
    key: string
    request_hash: string
    resource_id: string
    created_at: string
}
