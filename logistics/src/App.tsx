import { Navigate, Route, Routes } from 'react-router-dom'
import AppShell from '@/components/AppShell'
import { useSession } from '@/lib/session'
import Login from '@/pages/Login'
import Dashboard from '@/pages/Dashboard'
import Jobs from '@/pages/Jobs'
import NewJobForm from '@/pages/NewJobForm'
import JobDetail from '@/pages/JobDetail'
import EditJob from '@/pages/EditJob'
import Parties from '@/pages/Parties'
import PortGuide from '@/pages/PortGuide'
import Approvals from '@/pages/Approvals'
import Tutorial from '@/pages/Tutorial'

export default function App() {
  const session = useSession()
  if (!session) return <Login />
  return (
    <Routes>
      <Route element={<AppShell user={session.user} />}>
        <Route index element={<Dashboard />} />
        <Route path="isler" element={<Jobs />} />
        <Route path="isler/:id" element={<JobDetail />} />
        <Route path="isler/:id/duzenle" element={<EditJob />} />
        <Route path="baslangic" element={<Tutorial />} />
        <Route path="onaylar" element={<Approvals />} />
        <Route path="taraflar" element={<Parties />} />
        <Route path="rehber" element={<PortGuide />} />
        <Route path="yeni" element={<NewJobForm />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
