import { VerificationJob } from '@/domain/entities/verification-job.ts'

export interface AdmitVerificationJobInput {
    id: string
    userId: string
    totalCount: number
    requestHash: string
    idempotencyKey: string
    inputObjectKey?: string
}

export type JobAdmissionResult =
    | { kind: 'admitted'; job: VerificationJob }
    | { kind: 'replay'; job: VerificationJob }
    | { kind: 'insufficient-funds' }
    | { kind: 'conflict' }

export interface VerificationJobAdmissionRepository {
    admit(input: AdmitVerificationJobInput): Promise<JobAdmissionResult>
}
