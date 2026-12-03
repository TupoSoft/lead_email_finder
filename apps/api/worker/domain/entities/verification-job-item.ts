export const VERIFICATION_JOB_ITEM_STATUSES = [
    'pending',
    'processing',
    'completed',
    'failed',
    'cancelled',
] as const

export type VerificationJobItemStatus = (typeof VERIFICATION_JOB_ITEM_STATUSES)[number]

export interface VerificationJobItem {
    id: string
    jobId: string
    email: string
    status: VerificationJobItemStatus
    createdAt: Date
    updatedAt: Date
}
