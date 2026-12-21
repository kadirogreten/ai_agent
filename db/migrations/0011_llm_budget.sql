-- 0011: Aylık LLM bütçesi (USD). Ay içindeki harcama + sıradaki çağrının en kötü durum tutarı bu sınırı aşacaksa çağrı yapılmaz.
ALTER TABLE lg_llm_settings
  ADD COLUMN monthly_budget_usd NUMERIC(8,2) NOT NULL DEFAULT 20 CHECK (monthly_budget_usd >= 0);
