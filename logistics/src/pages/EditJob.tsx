import { useParams } from 'react-router-dom'
import { api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { ErrorState, Loading } from '@/design/ui'
import NewJobForm from './NewJobForm'

/** Var olan talebi aynı formla düzenler. */
export default function EditJob() {
  const { id = '' } = useParams()
  const d = useAsync(() => api.shipment(id), [id])
  if (d.status === 'loading' && !d.data) return <Loading />
  if (!d.data) return <ErrorState message={d.error?.message ?? 'İş yüklenemedi'} onRetry={d.reload} />
  return <NewJobForm key={id} initial={d.data} />
}
