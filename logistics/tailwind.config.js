/** Renkler tek kaynaktan: src/index.css içindeki CSS değişkenleri (tasarım kanvasındaki "Arayüz temelleri"). */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'system-ui', 'sans-serif'] },
      colors: {
        bg: 'var(--bg)', surface: 'var(--surface)', subtle: 'var(--subtle)',
        line: 'var(--border)', 'line-strong': 'var(--border-strong)',
        ink: 'var(--ink)', 'ink-2': 'var(--text-2)', 'ink-3': 'var(--text-3)',
        brand: { DEFAULT: 'var(--brand)', hover: 'var(--brand-hover)', 50: 'var(--brand-50)', 100: 'var(--brand-100)' },
        warn: { DEFAULT: 'var(--warn)', bg: 'var(--warn-bg)', line: 'var(--warn-border)', dot: '#F59E0B' },
        ok: { DEFAULT: 'var(--ok)', bg: 'var(--ok-bg)', dot: '#12B76A' },
        bad: { DEFAULT: 'var(--bad)', bg: 'var(--bad-bg)', dot: '#D92D20' },
        neutral: { bg: 'var(--neutral-bg)', dot: '#98A2B3' },
      },
      boxShadow: { card: '0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.04)' },
    },
  },
  plugins: [],
}
