import { AppError } from '../../../http/errors'
import { StorageError } from '../../../storage'
import { UploadsFailure } from '../domain/errors'

/**
 * Each failure maps to a status and a code the client can act on: retry the transfer, start a
 * new upload, or pick a different file. A single generic conflict would leave the UI guessing.
 */
export function toUploadsAppError(error: unknown) {
  // The storage layer rejects a request the contract let through - most plausibly when
  // PRIVATE_STORAGE_UPLOAD_MAX_BYTES is configured below the contract's own limit. That is the
  // caller asking for something invalid, so it must not surface as a 500. Only this kind:
  // `invalid_key` means a backend-generated key was malformed, which is a bug and must stay loud.
  if (error instanceof StorageError && error.kind === 'invalid_request') {
    return new AppError(422, 'INVALID_INPUT', 'Проверьте правильность заполнения полей', error.details)
  }

  if (!(error instanceof UploadsFailure)) return error

  if (error.kind === 'forbidden') {
    return new AppError(403, 'FORBIDDEN', 'Нет разрешения на изменение фотографии')
  }
  if (error.kind === 'storage_unavailable') {
    return new AppError(503, 'STORAGE_UNAVAILABLE', 'Хранилище недоступно. Повторите попытку')
  }

  if (error.kind === 'not_found') {
    return new AppError(404, 'NOT_FOUND', 'Загрузка не найдена', error.message)
  }
  if (error.kind === 'expired') {
    return new AppError(410, 'UPLOAD_EXPIRED', 'Срок загрузки истёк', error.message)
  }
  if (error.kind === 'not_completed') {
    return new AppError(409, 'UPLOAD_NOT_COMPLETED', 'Загрузка ещё не завершена', error.message)
  }
  if (error.kind === 'conflict') return new AppError(409, 'VERSION_CONFLICT', 'Фото профиля изменилось. Обновите данные и попробуйте снова', error.message)
  return new AppError(409, 'UPLOAD_REJECTED', 'Файл не прошёл проверку', error.message)
}

export async function executeUploads<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    throw toUploadsAppError(error)
  }
}
