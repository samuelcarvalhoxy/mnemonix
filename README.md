# MnemolumeApp

Plataforma de exercícios de mnemônica para estudos, números, baralho e prática pessoal. Inclui Sistema Maior, Sistema Dominic, Palácio da Memória, sequências de números, baralho e recuperação ativa. Cada modalidade tem cinco níveis.

## Desenvolvimento

```sh
npm ci
npm run build
npm test
```

Para testar somente os treinos locais, rode `python3 -m http.server 8000 --directory public`. Para usar as funções Vercel, rode `vercel dev` com um banco de desenvolvimento.

## Hospedagem e e-mails

- `DATABASE_URL` é a conexão Neon usada em produção. O aplicativo migra o esquema existente com DDL aditivo e importa o perfil antigo na primeira carga. A versão anterior continua com suas tabelas de origem e pode ser restaurada pela Vercel.
- Em prévias, contas e escrita só são habilitadas com `MNEMOLUME_PREVIEW_DATABASE_URL`, apontando para um banco isolado. O modo visitante funciona sem banco.
- Configure `MNEMOLUME_EMAIL_FROM` e `RESEND_API_KEY` com um remetente autorizado, ou use `MNEMOLUME_SMTP_HOST`, `MNEMOLUME_SMTP_PORT`, `MNEMOLUME_SMTP_USER` e `MNEMOLUME_SMTP_PASSWORD` com TLS. Para outro endereço do app, configure `MNEMOLUME_APP_URL` com a origem HTTPS correspondente. As chaves ficam somente no servidor. Se o e-mail estiver desativado, o cadastro novo permanece fechado.
- Antes de lançar, confirme o recebimento real de um e-mail de cadastro e de recuperação. Verifique uma conta anterior e o progresso sincronizado em dois navegadores. As solicitações de direitos entram em `mnemonix_privacy_requests` para atendimento pelo responsável. Revise a identificação e o canal público do controlador antes da divulgação comercial.

Veja [a auditoria e as decisões de implementação](AUDITORIA.md).

## John Place

Abra Treinos → John Place. O modo adaptativo utiliza blocos de até três trechos, pistas graduais, recuperação livre, transições, reparo direcionado e um teste integral. O clássico acumula os trechos do começo. A correção alinha palavras na ordem, ignorando pontuação e maiúsculas. Rigoroso penaliza diferenças lexicais (inclusive acento); Inteligente (padrão) ignora acentos e penaliza prováveis erros ortográficos simples em 10% do peso de uma palavra; Flexível reduz esse peso a 5% e admite algumas diferenças de duas letras em palavras longas com peso de 25%. Omissões, acréscimos e demais substituições têm peso integral; números não recebem tolerância ortográfica. Similaridade de grafia não garante equivalência de significado. A pontuação usa até duas casas decimais, sem recalcular resultados anteriores. Cada texto tem tolerância configurável de 0 a 99% de erro (padrão 5%). A precisão medida não é aumentada por aprovação manual: dentro da tolerância a resposta é aprovada; abaixo dela, escolha aceitar manualmente, repetir a mesma fase ou revisar. A aceitação manual avança sem penalidade de progresso e é registrada como tal. As configurações são sincronizadas com o documento, sem migração SQL. Textos de até 1.500 palavras/12.000 caracteres, até 12 por perfil. O material fica no navegador para visitantes e é sincronizado com a conta para usuários autenticados; respostas completas não são armazenadas. Leitura em voz alta opcional usa somente vozes locais em português. A resposta por voz opcional utiliza SpeechRecognition do navegador em pt-BR; o microfone só é ativado por ação explícita. O modo local é oferecido quando o modelo de idioma já estiver disponível; caso contrário, o serviço do navegador pode processar o áudio remotamente. Não há envio de áudio ao servidor do aplicativo, armazenamento de gravações nem cobrança por API própria. Pause, retome e revise a transcrição antes da avaliação. A compatibilidade e os limites de duração dependem do navegador; mantenha a digitação como alternativa. Revisões espaçadas são liberadas no horário previsto; não há notificações externas. As etapas concluídas não estimam porcentagem de memória permanente.

## Identidade e compatibilidade

Marca pública: MnemolumeApp. Projeto Vercel e pacote npm: `mnemolumeapp`. URL canônica: `https://mnemolumeapp.vercel.app`. As variáveis `MNEMOLUME_*` têm prioridade, com fallback para `MNEMONIX_*`. O esquema SQL, as chaves de armazenamento local e o nome do cookie permanecem inalterados para manter compatibilidade com contas e dados. O armazenamento local e cookies são específicos de cada domínio: usuários que treinam como visitantes devem manter acesso ao endereço antigo para consultar seu progresso local.

## Analytics e legal/suporte (pacote em preparação)

- Analytics first-party mínimo fica **desligado por padrão**. Veja `ANALYTICS.md` para flag, HMAC, consentimento, retenção, consultas D1/D7 e rollback.
- Rotas públicas preparadas: `#legal/termos`, `#legal/privacidade` e `#suporte`.
- Contato temporário: `mnemolumeapp@gmail.com`.
- Cancelamento/reembolso e identificação formal completa seguem como pendências explícitas antes de qualquer cobrança.
