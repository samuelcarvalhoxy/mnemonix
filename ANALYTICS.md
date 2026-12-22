# Analytics mínimo — desligado por padrão

Este pacote prepara analytics first-party mínimo sem ativar coleta.

## Estado padrão

Sem as três variáveis abaixo, o servidor não cria tabelas de analytics, não grava eventos e o endpoint responde sem acessar o banco:

- `MNEMOLUME_ANALYTICS_ENABLED=true`
- `MNEMOLUME_ANALYTICS_HMAC_KEY` — segredo dedicado com pelo menos 32 caracteres, inserido somente no painel seguro da hospedagem
- `MNEMOLUME_ANALYTICS_SCOPE` — escopo estável do piloto, por exemplo `pilot-2026-12`

Além da flag do servidor, eventos vinculados à conta exigem opt-in específico do usuário. O opt-in de ofertas não autoriza analytics.

Com a flag desligada (ou status desconhecido/falha ao consultar `GET /api/analytics`), a interface é inerte: nenhum checkbox/formulário de analytics é exibido, nenhum opt-in local é gravado e nenhum evento é enfileirado ou enviado. A UI só aparece depois que o servidor confirma `enabled: true`.

## Eventos e semântica

- `signup_mail_accepted`: pendente persistido e e-mail aceito pelo provedor. É contagem agregada de envios aceitos, não de pessoas; HTTP 202 genérico, conta existente, cooldown e pendente incompatível não contam.
- `email_verified`: somente quando a confirmação cria efetivamente a conta e o usuário ativa o opt-in na tela de confirmação.
- `login_success`, `password_reset_completed`: somente após sucesso e com consentimento.
- `first_sync`: primeira escrita válida deduplicada por pseudônimo; GET, criação da linha vazia e retry não contam.
- `training_activity_day`: marcador diário deduplicado de treino concluído, base para D1/D7.
- Cliente: `page_view` agregado por rota permitida, `johnplace_started`, `johnplace_completed`, `training_completed`. O cliente não declara usuário, timestamp, URL, token ou conteúdo.

Pseudônimo: HMAC-SHA256 no servidor sobre ID interno + escopo, com chave dedicada. Não é anonimização. Não ligar visitante anônimo à conta por heurística.

## Retenção e custo Neon

- Marcadores/eventos pseudonimizados: até 14 dias.
- Agregados diários sem identificadores: até 90 dias.
- Limpeza oportunista no mesmo acesso de escrita; sem polling, ping ou job que acorde o banco.
- Cliente agrupa até 20 eventos e envia no máximo a cada 30 segundos ou ao ocultar a aba.
- Antes de ativar, confirmar plano/consumo Neon e monitorar CU-h/transferência. Em 75% do limite, desligar a flag opcional e priorizar autenticação/dados.

## Schema reversível

As tabelas `mnemonix_analytics_consents`, `mnemonix_analytics_events` e `mnemonix_analytics_daily` só são criadas preguiçosamente quando a flag está ligada e há consentimento/evento válido. Desligar `MNEMOLUME_ANALYTICS_ENABLED` interrompe coleta sem novo deploy. Rollback do código pode ser feito por reversão do PR; as tabelas podem permanecer inertes ou ser removidas depois, em operação separada e aprovada, sem tocar dados de conta/treino.

## Consultas de funil

Agregados diários:

```sql
SELECT event_day, event_name, module, route, total
FROM mnemonix_analytics_daily
WHERE event_day >= CURRENT_DATE - interval '30 days'
ORDER BY event_day, event_name, module, route;
```

Eventos de conta por dia:

```sql
SELECT event_day, event_name, count(*) AS events,
       count(DISTINCT subject_hash) AS subjects
FROM mnemonix_analytics_events
WHERE subject_hash IS NOT NULL
GROUP BY event_day, event_name
ORDER BY event_day, event_name;
```

Retorno D1/D7 por coorte madura de primeiro treino:

```sql
WITH activity AS (
  SELECT subject_hash, min(event_day) AS first_day
  FROM mnemonix_analytics_events
  WHERE event_name = 'training_activity_day' AND subject_hash IS NOT NULL
  GROUP BY subject_hash
), cohort AS (
  SELECT first_day, count(*) AS denominator
  FROM activity
  WHERE first_day + 7 < CURRENT_DATE
  GROUP BY first_day
)
SELECT c.first_day, c.denominator,
  count(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM mnemonix_analytics_events e
    WHERE e.subject_hash = a.subject_hash
      AND e.event_name = 'training_activity_day'
      AND e.event_day = a.first_day + 1
  )) AS returned_d1,
  count(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM mnemonix_analytics_events e
    WHERE e.subject_hash = a.subject_hash
      AND e.event_name = 'training_activity_day'
      AND e.event_day = a.first_day + 7
  )) AS returned_d7
FROM cohort c
JOIN activity a ON a.first_day = c.first_day
GROUP BY c.first_day, c.denominator
ORDER BY c.first_day;
```

Exibir sempre numerador e denominador; não transformar amostras pequenas em porcentagem sem contexto.
