export type VerificationJobStatus = 'pending' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface VerificationJob {
    id: string
    userId: string
    status: VerificationJobStatus
    totalCount: number
    processedCount: number
    billableCount: number
    inputObjectKey: string | null
    createdAt: Date
    updatedAt: Date
}
