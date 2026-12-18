import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronDown, RotateCcw } from 'lucide-react'
import { useSession } from '@/lib/session'
import { Button, Card, LinkButton, PageHeader } from '@/design/ui'

type Step = {
  id: string
  title: string
  minutes: number
  goal: string
  /** Sırayla yapılacaklar. */
  todo: ReactNode[]
  /** Doğru çalışıyorsa görülecekler. */
  expect: string[]
  link?: { to: string; label: string }
}

const K = ({ children }: { children: ReactNode }) => <strong className="font-semibold text-ink">{children}</strong>
const V = ({ children }: { children: ReactNode }) => <code className="rounded bg-neutral-bg px-1.5 py-0.5 font-mono text-[12.5px]">{children}</code>

/** Deneme senaryosu: İstanbul'dan Dakar'a gemiye teslim, 1 kap 150 kg. Rakamlar örnektir. */
const STEPS: Step[] = [
  {
    id: 'taraflar', title: 'Tarafları ekleyin', minutes: 3,
    goal: 'Müşteriyi, fiyat soracağınız forwarder\'ı ve varış acentasını bir kez tanımlarsınız; sonraki işlerde listeden seçilir.',
    todo: [
      <><K>Taraf ekle</K>: Ad <V>Deneme Denizcilik</V>, rol <K>Müşteri</K>, kâr marjı <V>15</V>. Kaydedin.</>,
      <><K>Taraf ekle</K>: Ad <V>Deneme Forwarder</V>, rol <K>Forwarder</K>, şehir <V>İstanbul</V>, dil Türkçe.</>,
      <><K>Taraf ekle</K>: Ad <V>Deneme Acenta</V>, rol <K>Varış acentası</K>, şehir <V>Dakar</V>, ülke <V>Senegal</V>.</>,
    ],
    expect: ['Üç taraf listede görünür.', 'Müşteriye tıklayınca sağda "Kâr marjı %15" yazar.', 'Rol filtresinde "Forwarder" seçilince yalnız forwarder kalır.'],
    link: { to: '/taraflar', label: 'Taraflar sayfasını aç' },
  },
  {
    id: 'yeni-is', title: 'Talebi girin', minutes: 4,
    goal: 'Müşteriden gelen talebi forma girersiniz; sistem eksik bilgiyi işaretler ve ücrete esas ağırlığı hesaplar.',
    todo: [
      <>Müşteri: <V>Deneme Denizcilik</V>. PML referansını boş bırakın.</>,
      <>Toplama ülkesi <V>Türkiye</V>, şehir <V>İstanbul</V>, açık adres <V>Tuzla</V>, hazır olma <K>Hazır</K>.</>,
      <>Paket: boy <V>120</V>, en <V>80</V>, yükseklik <V>80</V>, ağırlık <V>150</V>.</>,
      <>Kargo türü <K>Genel kargo</K>. Teslim <K>Gemiye teslim (DOB)</K>.</>,
      <>Gemi adı <V>DENEME</V>, liman <V>Dakar</V>, ETA olarak 10 gün sonrasını seçin.</>,
      <>Çıkan öneride <K>DSS kullan</K>'a basın, sonra <K>İşi oluştur</K>.</>,
    ],
    expect: ['Paket girilince "Ücrete esas 150 kg" yazar (hacimsel 128 kg, brüt daha büyük).', 'Dakar yazınca "Rehberdeki öneri: DSS" çıkar.', 'Sağdaki özet 6 / 6 tamam olur.', 'İş açılır, aşama "Maliyet", durum "Sizi bekliyor".'],
    link: { to: '/yeni', label: 'Yeni iş formunu aç' },
  },
  {
    id: 'maliyet', title: 'Maliyet sorun ve yanıtı girin', minutes: 5,
    goal: 'Acentalara gidecek sorgu metni hazır gelir. Yanıt gelince tutarı girer, teklife girecek olanı seçersiniz.',
    todo: [
      <>İşi açın, <K>Maliyet</K> sekmesine geçin, <K>Maliyet sor / ekle</K>.</>,
      <>Taraf <V>Deneme Forwarder</V>, tür <K>Havayolu</K>. Sorgu metnini okuyun, <K>Kaydet</K>.</>,
      <>Satırdaki <K>Yanıt gir</K>: kg fiyatı <V>8,6</V>, <K>uygula</K> bağlantısına basın, havayolu <V>TK</V>, süre <V>2-3 Days</V>. Kaydedin.</>,
      <>İkinci kayıt: taraf <V>Deneme Acenta</V>, tür <K>DOB</K>, <K>Yanıt geldi</K>, toplam maliyet <V>700</V>, süre <V>Estimated 2 Days</V>.</>,
      <>İki satırda da <K>Seç</K>'e basın.</>,
    ],
    expect: ['Sorgu metni İngilizce gelir ve gemi adını içermez.', 'Sorgu kaydedilince iş "Dış yanıt bekleniyor" olur.', 'Kg fiyatı × 150 kg = 1.290 $ hesaplanır.', 'Altta "Seçilen maliyetlerin toplamı 1.990 $" yazar.'],
    link: { to: '/isler', label: 'İşler listesini aç' },
  },
  {
    id: 'teklif', title: 'Teklifi hazırlayın', minutes: 4,
    goal: 'Teklif SOP\'deki Step 1 / Step 2 kalıbında hazır gelir; satış tutarları müşteri marjıyla önerilir, siz düzeltirsiniz.',
    todo: [
      <><K>Teklif</K> sekmesine geçin. Hitap: <V>Ahmet Bey</V>.</>,
      <>Airfreight ve DOB Charges satırlarının dolu geldiğini görün. Boş kalan iki satıra tutar yazın: EXW <V>295</V>, Customs Clearance+AWB <V>750</V>.</>,
      <>Bir tutarı elle değiştirin, sonra <K>Öneriyi uygula</K> ile geri getirin.</>,
      <><K>Taslak olarak kaydet</K>, ardından <K>Onaya gönder</K>.</>,
    ],
    expect: ['Airfreight 1.484 $, DOB Charges 805 $ olarak önerilir (maliyet × 1,15, yukarı yuvarlanmış).', 'Sağda satış toplamı, seçili maliyet ve fark görünür.', '"Müşteriye gidecek metin" siz yazdıkça güncellenir.', 'Kaydetmek müşteriye bir şey göndermez.'],
  },
  {
    id: 'onay', title: 'Onaylayın ve müşteri yanıtını işleyin', minutes: 3,
    goal: 'Hiçbir teklif onaysız müşteriye gitmez. Onaylanan metni kopyalayıp kendi postanızdan gönderirsiniz.',
    todo: [
      <>Sol menüden <K>Onaylar</K>'ı açın; teklifi görün, <K>Teklifi incele</K>.</>,
      <><K>Teklifi onayla</K>, sonra <K>Metni kopyala</K> ile metni alın.</>,
      <><K>Müşteriye gönderildi</K>'ye basın, ardından <K>Müşteri onayladı</K>.</>,
    ],
    expect: ['"Müşteriye gönderildi" sonrası aşama "Onay", durum "Dış yanıt bekleniyor" olur.', '"Müşteri onayladı" sonrası aşama "Rezervasyon", sıradaki adım "Rezervasyon yapın" olur.', 'Gönderilmiş teklif değiştirilemez; "Yeni sürüm oluştur" gerekçe ister.'],
    link: { to: '/onaylar', label: 'Onaylar sayfasını aç' },
  },
  {
    id: 'operasyon', title: 'Operasyonu takip edin', minutes: 6,
    goal: 'Rezervasyondan teslimata her adımı kaydedersiniz; işin aşaması bu kayıtlardan belirlenir ve müşteri bildirimi hazır gelir.',
    todo: [
      <><K>Operasyon</K> sekmesi → Rezervasyon kartında <K>Gir</K>: forwarder <V>Deneme Forwarder</V>, MAWB <V>23546137276</V>, uçuş no <V>TK0501</V>, varış acentası <V>Deneme Acenta</V>.</>,
      <><K>Adım ekle</K> → önerilen "Rezervasyon alındı" → Kaydet. Çıkan müşteri bildirimini okuyun.</>,
      <>Toplama kartında <K>Araç bilgisi</K>: plaka ve şoför adı yazın; <K>Bildirim metni</K>'ne bakın.</>,
      <>Rezervasyonu <K>Düzenle</K> → Ambar tartısı: kap <V>2</V>, brüt <V>180</V>, ücrete esas <V>180</V>.</>,
      <><K>Adım ekle</K> ile sırayla ilerleyin: Toplama planlandı, Toplandı, Ambar girişi, İhracat gümrüğü, Kalkış, Varış.</>,
    ],
    expect: ['MAWB "235-46137276" biçimine çevrilir; eksik haneli MAWB reddedilir.', 'Her adımda sistem sıradaki adımı önerir ve üstteki çubuk ilerler.', 'Tartı sonrası "Tartı tekliften 30 kg fazla; kap sayısı 1 → 2. Teklifi revize edin." uyarısı çıkar.', '"Hazır metinler"de Pre-alert, MAWB ve uçuşla dolu gelir.'],
  },
  {
    id: 'belgeler', title: 'Belgeleri işaretleyin', minutes: 2,
    goal: 'İş için beklenen belgelerin hangisi geldi, hangisi eksik; tek listede görürsünüz. Dosyalar sistemde saklanmaz.',
    todo: [
      <><K>Belgeler</K> sekmesini açın.</>,
      <>Ticari fatura satırında durumu <K>Alındı</K> yapın, "nerede" alanına <V>e-posta, 18.12</V> yazın, <K>Kaydet</K>.</>,
    ],
    expect: ['Genel kargoda 9 belge listelenir (MSDS yalnız tehlikeli maddede çıkar).', 'Üstteki "eksik" sayısı bir azalır.'],
  },
  {
    id: 'pod', title: 'Teslim ve POD ile işi kapatın', minutes: 2,
    goal: 'Teslim edildi ve POD alındı kayıtlarıyla iş tamamlanır.',
    todo: [
      <><K>Operasyon</K> sekmesinde kalan adımları ekleyin: Varış gümrüğü, Araç teslimata çıktı, Teslim edildi.</>,
      <>"Hazır metinler"den <K>POD talebi</K> metnine bakın.</>,
      <><K>Adım ekle</K> → "POD alındı".</>,
      <>Ana sayfaya dönün.</>,
    ],
    expect: ['"Teslim edildi" sonrası aşama "POD", sıradaki adım "POD isteyin" olur.', '"POD alındı" sonrası iş "Tamamlandı" olur; şoför bilgisi sistemden silinir.', 'Ana sayfada "Bu hafta tamamlanan" 1 artar.', 'Yanlış girilen adım çöp kutusuyla silinirse aşama geri gelir.'],
    link: { to: '/', label: 'Ana sayfayı aç' },
  },
  {
    id: 'dg', title: 'İsteğe bağlı: tehlikeli madde talebi', minutes: 3,
    goal: 'Tehlikeli maddede iş, müşteriden MSDS gelene kadar maliyet aşamasına geçmez.',
    todo: [
      <>Yeni bir iş açın; aynı bilgileri girin, kargo türünü <K>Tehlikeli madde (DG)</K> seçin, teslimi <K>Havalimanı teslim</K>, havalimanı <V>DSS</V>, deadline girin.</>,
      <>İşin <K>Belgeler</K> sekmesinde MSDS satırını <K>Alındı</K> yapıp kaydedin, sayfayı yenileyin.</>,
      <><K>Maliyet</K> sekmesinde havayolu sorgu metnine bakın.</>,
    ],
    expect: ['İş "Talep" aşamasında açılır; sıradaki adım "müşteriden MSDS isteyin" olur.', 'MSDS alındı işaretlenince aşama "Maliyet" olur.', 'Sorgu metni "DANGEROUS GOODS" ve özel paketleme sorusunu içerir.'],
    link: { to: '/yeni', label: 'Yeni iş formunu aç' },
  },
]

const LIMITS = [
  'E-posta gönderimi yok: sorgu, teklif ve bildirim metinleri kopyalanıp kendi postanızdan gönderilir.',
  'Dosya yükleme yok: belgelerin yalnız durumu ve nerede olduğu tutulur.',
  'Kur tanımlı değil: satış önerisi yalnız teklifle aynı para birimindeki maliyetler için yapılır.',
  'Teklifin sonuna standart şartlar metni eklenmiyor; PDF çıktısı yok.',
]

function load(key: string): string[] {
  try { const v = JSON.parse(localStorage.getItem(key) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [] } catch { return [] }
}

/** Başlangıç rehberi: sistemi baştan sona bir deneme işiyle sınamak için adım adım yol. İşaretler bu tarayıcıda saklanır. */
export default function Tutorial() {
  const session = useSession()
  const key = `lg-tutorial:${session?.user.email ?? 'anon'}`
  const [done, setDone] = useState<string[]>(() => load(key))
  const [open, setOpen] = useState<string | null>(() => STEPS.find((s) => !load(key).includes(s.id))?.id ?? null)
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(done)) } catch { /* depolama kapalı: işaretler yalnız bu oturumda kalır */ } }, [done, key])

  const total = STEPS.length
  const count = STEPS.filter((s) => done.includes(s.id)).length
  const minutes = STEPS.reduce((a, s) => a + s.minutes, 0)
  const toggle = (s: Step, i: number) => {
    const now = !done.includes(s.id)
    setDone((d) => (now ? [...d, s.id] : d.filter((x) => x !== s.id)))
    if (now) setOpen(STEPS.slice(i + 1).find((n) => !done.includes(n.id))?.id ?? null)
  }

  return (
    <>
      <PageHeader title="Başlangıç rehberi"
        desc={`Sistemi bir deneme işiyle baştan sona sınayın: talepten POD'a ${total} adım, yaklaşık ${minutes} dakika. Sırayla ilerleyin; her adım bir öncekinin üzerine kurulur.`}
        actions={count > 0 ? <Button variant="secondary" onClick={() => { setDone([]); setOpen(STEPS[0].id) }}><RotateCcw size={15} aria-hidden /> İşaretleri sıfırla</Button> : undefined} />

      <Card pad="px-5 py-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-sm"><span className="font-semibold">{count === total ? 'Tüm adımlar tamamlandı' : `${count} / ${total} adım tamamlandı`}</span><span className="text-ink-3">{Math.round((count / total) * 100)}%</span></div>
          <div role="progressbar" aria-label="Rehber ilerlemesi" aria-valuemin={0} aria-valuemax={total} aria-valuenow={count} className="h-2 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${(count / total) * 100}%` }} />
          </div>
          <span className="hint">Örnek adlar ve rakamlar denemedir; kendi müşteri ve acentalarınızı da kullanabilirsiniz. Deneme kayıtlarını sonra silebilirsiniz: işler iş detayındaki Sil ile, taraflar Taraflar sayfasından.</span>
        </div>
      </Card>

      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {STEPS.map((s, i) => {
          const isDone = done.includes(s.id)
          const isOpen = open === s.id
          return (
            <li key={s.id}>
              <Card pad="p-0" className={isOpen ? 'border-brand' : ''}>
                <div className="flex items-center gap-3 px-4 py-3">
                  <button type="button" role="checkbox" aria-checked={isDone} aria-label={`${i + 1}. adım tamamlandı: ${s.title}`} onClick={() => toggle(s, i)}
                    className={`flex h-9 w-9 flex-none items-center justify-center rounded-full border-2 text-sm font-bold ${isDone ? 'border-ok bg-ok text-white' : 'border-line-strong bg-surface text-ink-2 hover:border-brand'}`}>
                    {isDone ? <Check size={18} aria-hidden /> : i + 1}
                  </button>
                  <button type="button" aria-expanded={isOpen} aria-controls={`step-${s.id}`} onClick={() => setOpen(isOpen ? null : s.id)}
                    className="flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-3 text-left">
                    <span className="flex min-w-0 flex-col">
                      <span className={`text-base font-semibold ${isDone ? 'text-ink-2' : ''}`}>{s.title}</span>
                      <span className="text-[13px] text-ink-3">Yaklaşık {s.minutes} dk{isDone ? ' · tamamlandı' : ''}</span>
                    </span>
                    <ChevronDown size={18} aria-hidden className={`flex-none text-ink-3 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                  </button>
                </div>
                {isOpen && (
                  <div id={`step-${s.id}`} className="flex flex-col gap-4 border-t border-line px-4 pb-4 pt-3.5 sm:pl-16">
                    <p className="m-0 text-sm text-ink-2">{s.goal}</p>
                    <div className="grid gap-4 lg:grid-cols-2">
                      <div className="flex flex-col gap-2">
                        <span className="text-[11px] font-semibold tracking-wider text-ink-3">YAPILACAKLAR</span>
                        <ol className="m-0 flex list-decimal flex-col gap-2 pl-5 text-sm">{s.todo.map((t, k) => <li key={k} className="pl-1 text-ink-2">{t}</li>)}</ol>
                      </div>
                      <div className="flex flex-col gap-2 rounded-[10px] bg-ok-bg p-3.5">
                        <span className="text-[11px] font-semibold tracking-wider text-ok">GÖRMENİZ GEREKEN</span>
                        <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
                          {s.expect.map((e) => <li key={e} className="flex items-start gap-2"><Check size={16} aria-hidden className="mt-0.5 flex-none text-ok" /><span>{e}</span></li>)}
                        </ul>
                        <span className="text-[13px] text-ink-2">Farklı bir şey görürseniz adımı ve ekranda yazanı not alın.</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {s.link && <LinkButton to={s.link.to} variant="secondary">{s.link.label}</LinkButton>}
                      <Button onClick={() => toggle(s, i)} variant={isDone ? 'secondary' : 'primary'}>{isDone ? 'Tamamlanmadı olarak işaretle' : 'Bu adımı tamamladım'}</Button>
                    </div>
                  </div>
                )}
              </Card>
            </li>
          )
        })}
      </ol>

      <Card>
        <div className="flex flex-col gap-2.5">
          <h2 className="m-0 text-base font-semibold">Bu sürümde olmayanlar</h2>
          <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-sm text-ink-2">{LIMITS.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      </Card>
    </>
  )
}
