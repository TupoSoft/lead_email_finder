export interface CreditReservationRow {
    user_id: string
    operation_id: string
    amount: number
    state: 'reserved' | 'captured' | 'released'
    createdAt: string
    updatedAt: string
}
