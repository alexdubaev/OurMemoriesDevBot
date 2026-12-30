import { AppError } from '../../../http/errors'

export type Access = { familyId: string; userId: string; stamp: string; timezone: string; full: boolean }
export const missing = () => new AppError(404, 'NOT_FOUND', 'Книга или источник недоступны')
export const conflict = () => new AppError(409, 'VERSION_CONFLICT', 'Книгу изменили на другом устройстве')
export const invalid = (message = 'Проверьте состав книги') => new AppError(400, 'BAD_REQUEST', message)
export const changed = () => new AppError(409, 'CONFLICT', 'Некоторые фото больше недоступны. Проверьте книгу')
