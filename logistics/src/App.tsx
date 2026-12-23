import { Navigate, Route, Routes } from 'react-router-dom'
import AppShell from '@/components/AppShell'
import { useSession } from '@/lib/session'
import Login from '@/pages/Login'
import Dashboard from '@/pages/Dashboard'
import Analytics from '@/pages/Analytics'
import Settings from '@/pages/Settings'
import Jobs from '@/pages/Jobs'
import NewJobForm from '@/pages/NewJobForm'
import JobDetail from '@/pages/JobDetail'
import EditJob from '@/pages/EditJob'
import Parties from '@/pages/Parties'
import PortGuide from '@/pages/PortGuide'
import Approvals from '@/pages/Approvals'
import Tutorial from '@/pages/Tutorial'
import Mail from '@/pages/Mail'
import Account, { ForcedPasswordChange } from '@/pages/Account'

export default function App() {
  const session = useSession()
  if (!session) return <Login />
  // Geçici şifreyle giren kullanıcı önce kendi şifresini belirler (sunucu da diğer istekleri reddeder).
  if (session.user.must_change_password) return <ForcedPasswordChange />
  return (
    <Routes>
      <Route element={<AppShell user={session.user} />}>
        <Route index element={<Dashboard />} />
        <Route path="gosterge" element={<Analytics />} />
        <Route path="isler" element={<Jobs />} />
        <Route path="isler/:id" element={<JobDetail />} />
        <Route path="isler/:id/duzenle" element={<EditJob />} />
        <Route path="eposta" element={<Mail />} />
        <Route path="ayarlar" element={<Settings isAdmin={session.user.role === 'admin'} />} />
        <Route path="hesap" element={<Account />} />
        <Route path="kullanicilar" element={<Navigate to="/ayarlar?sekme=kullanicilar" replace />} />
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
