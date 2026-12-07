import { VerificationJob } from '@/domain/entities/verification-job.ts'

export interface VerificationJobRepositoryCreateInput {
    id: string
    userId: string
    totalCount: number
    inputObjectKey?: string
}

export interface GetVerificationJobInput {
    jobId: string
    userId: string
}

export interface VerificationJobRepository {
    create(input: VerificationJobRepositoryCreateInput): Promise<VerificationJob>
    getById(input: GetVerificationJobInput): Promise<VerificationJob | null>
}
