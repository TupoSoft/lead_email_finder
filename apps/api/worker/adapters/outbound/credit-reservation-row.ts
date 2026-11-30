export interface CreditReservationRow {
    user_id: string
    operation_id: string
    amount: number
    state: 'reserved' | 'captured' | 'released'
    created_at: string
    updated_at: string
}
