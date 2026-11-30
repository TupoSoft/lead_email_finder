import { VerificationJob, VerificationJobStatus } from '@/domain/entities/verification-job.ts'

export interface VerificationJobRow {
    id: string
    user_id: string
    status: VerificationJobStatus
    total_count: number
    processed_count: number
    billable_count: number
    input_object_key: string | null
    created_at: number
    updated_at: number
}

export function toVerificationJob(row: VerificationJobRow): VerificationJob {
    return {
        id: row.id,
        userId: row.user_id,
        status: row.status,
        totalCount: row.total_count,
        processedCount: row.processed_count,
        billableCount: row.billable_count,
        inputObjectKey: row.input_object_key,
        createdAt: new Date(row.created_at),
        updatedAt: new Date(row.updated_at),
    }
}
