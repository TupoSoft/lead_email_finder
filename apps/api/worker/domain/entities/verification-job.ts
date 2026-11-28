export const VERIFICATION_JOB_STATUSES = ['pending', 'queued', 'running', 'completed', 'failed', 'canceled'] as const

export type VerificationJobStatus = (typeof VERIFICATION_JOB_STATUSES)[number]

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
