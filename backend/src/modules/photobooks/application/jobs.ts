import { photoBookJobSchema, type PhotoBookJob } from '@web-app-demo/contracts'

type JobStatus = {
  id: string; kind: string; revision: number; state: string
  processed: number; total: number; error: string | null
}

export function describeJob(job: JobStatus, file: { id: string } | null): PhotoBookJob {
  const actions = job.state === 'running' || job.state === 'queued' ? ['cancel'] : file ? ['download']
    : job.state === 'stale' || job.error === 'unavailable' ? ['check'] : job.state === 'ready' && job.kind === 'preview' ? [] : ['retry']
  return photoBookJobSchema.parse({ jobId: job.id, revision: job.revision, kind: job.kind, state: job.state,
    processed: job.processed, total: job.total, fileId: file?.id ?? null, actions, error: job.error })
}
