# Estou bem — primeira versão pública gratuita (MVP)

Rede de segurança para quem vive sozinho: uma confirmação diária com um toque, lembretes primeiro à própria pessoa e, só depois da tolerância, aviso discreto a até duas pessoas de confiança que tenham aceitado o pedido na conta delas.

> **Estado atual:** pacote de código pronto para testar e publicar. **Não está online**, não tem contas criadas e não envia alertas reais enquanto não for configurado.
>
> **Não é um serviço de emergência.** Em emergência, ligar **112**.

## O que já está incluído

- PWA instalável no telemóvel (site que se guarda no ecrã principal), mobile-first e acessível.
- Interface em português de Portugal, botão grande e estados do dia.
- Hora limite, lembrete, tolerância, pausa e histórico.
- Até 2 pessoas de confiança, por ordem, com conta própria e consentimento: o dono adiciona nome+email, a pessoa cria conta com esse email e aceita/recusa o pedido dentro da conta. Sem links de convite.
- **Modo demonstração local** sem contas: dados só no browser, sem alertas reais.
- Integração preparada com Supabase (login por link de email, base de dados e RLS).
- SQL/migração em `supabase/migrations/`.
- Função de verificação de prazos para Vercel (`api/`) ou Netlify (`netlify/functions/`).
- Alertas por **notificação no telemóvel (Web Push)**, sem serviço externo nem chaves para copiar: o servidor gera as chaves VAPID automaticamente e guarda-as numa tabela privada do Supabase.
- Alertas por email (Mailjet/Brevo/Resend) apenas se configurado, como canal adicional, e apenas para contactos que aceitaram.
- Workflow GitHub Actions para chamar a verificação de 15 em 15 minutos.
- Rascunhos de privacidade e termos em linguagem simples.
- Testes da lógica de escalada.

## Testar já, sem contas e sem custos

Requer Node.js 20+ apenas para o servidor local de demonstração.

```bash
npm test
npm run check
npm start
```

Depois abrir `http://localhost:4173`.

Na demonstração podes confirmar o dia, mudar hora/tolerância, pôr pausa, adicionar pessoas e ver o histórico. Nada sai do browser e nenhum alerta é enviado.

## Publicar gratuitamente — caminho recomendado

Escolhe **um** alojamento: Vercel ou Netlify. Não precisas dos dois.

### Contas que a Andreia terá de criar em seu nome

1. **GitHub** — guardar o código e correr a verificação agendada.
2. **Supabase** — contas de utilizadores e base de dados.
3. **Vercel ou Netlify** — alojar o site/app.
4. **Resend** (ou outro fornecedor de email) — enviar lembretes/alertas por email.

Não partilhes palavras-passe. As chaves secretas vão apenas nos painéis de variáveis de ambiente.

### 1) Supabase

1. Criar projeto gratuito, preferindo uma região europeia se disponível.
2. Abrir **SQL Editor** e executar, por ordem, `supabase/migrations/202612170001_estou_bem.sql`, `supabase/migrations/202612170002_web_push.sql`, `supabase/migrations/202612170003_fix_pgcrypto.sql` e `supabase/migrations/202612170004_contas_confianca.sql` (a 002–004 são idempotentes). Em instalações existentes, executar apenas as migrations ainda não executadas; a 004 passa as pessoas de confiança para contas próprias, preserva contactos aceites antigos e remove o fluxo anónimo por link/token.
3. Em **Authentication → URL Configuration**, definir o URL do site publicado e URLs de redirecionamento permitidos.
4. Em **Authentication → Providers → Email**, manter login por email/magic link.
5. Copiar para `public/config.js` apenas:
   - `supabaseUrl`: URL do projeto;
   - `supabaseAnonKey`: chave `anon`/publishable.
   
   Esta chave é pública por desenho; a proteção vem das políticas RLS. **Nunca** colocar `service_role` no browser.
6. Guardar a `service_role` apenas nas variáveis secretas do alojamento.

### 2) Vercel ou Netlify

Publicar esta pasta como projeto. Não há passo de build.

- **Vercel:** framework “Other”, output `public` (já está em `vercel.json`). Endpoint: `/api/check-deadlines`.
- **Netlify:** publish `public`, functions `netlify/functions` (já está em `netlify.toml`). Endpoint: `/.netlify/functions/check-deadlines`.

Variáveis secretas no alojamento (nomes em `.env.example`):

| Variável | Para quê |
|---|---|
| `SUPABASE_URL` | URL do projeto Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Ler perfis e registar alertas no servidor |
| `CRON_SECRET` | Proteger o endpoint de verificação |
| `APP_URL` | URL público da app, usado nas mensagens |
| `RESEND_API_KEY` | Enviar email; sem isto fica em modo seco |
| `ALERT_FROM_EMAIL` | Remetente verificado no fornecedor de email |

Sem fornecedor de email configurado, os alertas seguem só por notificação push. `VAPID_SUBJECT` é opcional (contacto técnico do servidor push; por omissão usa `ALERT_FROM_EMAIL` ou `APP_URL`). Não é preciso criar nem copiar chaves VAPID: são geradas no servidor na primeira utilização e ficam em `server_secrets`, acessível só à `service_role`.

### 3) Email

1. Criar conta Resend gratuita.
2. Verificar um remetente/domínio conforme as instruções do fornecedor. Um domínio próprio pode custar dinheiro; no início usa apenas opções gratuitas permitidas pelo fornecedor e testa a entregabilidade.
3. Criar API key e guardá-la só no alojamento.
4. Enviar primeiro alertas de teste para emails da própria Andreia/equipa de teste.

Alternativas de email podem ser ligadas substituindo `sendEmail` em `src/check-deadlines.mjs`.

### 4) Verificação de 15 em 15 minutos

O ficheiro `.github/workflows/check-deadlines.yml` chama o endpoint protegido.

No GitHub, em **Settings → Secrets and variables → Actions**, criar:

- `ESTOU_BEM_CHECK_URL`: URL completo do endpoint publicado;
- `ESTOU_BEM_CRON_SECRET`: o mesmo valor de `CRON_SECRET` no alojamento.

Testar primeiro com **Run workflow** manual. Só depois confiar no agendamento.

## Limites dos planos gratuitos e custos futuros

Os planos mudam; confirmar sempre nas páginas oficiais antes de lançar.

- Alojamento gratuito pode ter limites de tráfego/funções e, em alguns serviços, restrições a uso comercial.
- Base de dados gratuita pode ter limites de tamanho/utilizadores, pouca retenção de logs e, em alguns fornecedores, pausa por inatividade. Para um serviço de segurança, uma pausa silenciosa é um risco: monitorizar e considerar plano pago quando houver utilizadores reais dependentes.
- Email gratuito tem quotas e pode cair em spam sem domínio/remetente bem configurado.
- SMS normalmente custa por mensagem; não está incluído neste MVP.
- Domínio próprio, lojas de apps, backups, suporte e planos pagos são custos futuros possíveis.
- Google Play/App Store não são necessários no início: a PWA instala-se a partir do browser.

## Checklist antes de convidar pessoas reais

- [ ] Testar demonstração local.
- [ ] Publicar em endereço gratuito, ainda sem divulgar.
- [ ] Criar conta de teste e confirmar login por email.
- [ ] Confirmar que um utilizador não vê dados de outro (RLS).
- [ ] Adicionar pessoa de teste (nome+email), criar conta com esse email e aceitar/recusar o pedido na conta dela; confirmar estados «à espera que crie conta»/«à espera que aceite»/«aceitou»/«recusou» e que ela consegue deixar de ser pessoa de confiança.
- [ ] Confirmar que contacto pendente/recusado nunca recebe alerta.
- [ ] Testar lembrete, tolerância, 1.ª pessoa e 2.ª pessoa com horas curtas.
- [ ] Testar pausa e confirmação depois da hora.
- [ ] Confirmar que não há alertas duplicados.
- [ ] Rever privacidade/termos e preencher responsável/contacto.
- [ ] Testar com 3–5 pessoas conhecidas durante 7 dias.
- [ ] Registar falsos alarmes e ajustar tolerância/lembretes.
- [ ] Só depois abrir a mais pessoas.

## Segurança e privacidade

- Sem localização permanente e sem publicidade.
- Guardar só conta, definições, confirmações, contactos e eventos de alerta.
- Consentimento explícito das pessoas de confiança.
- Pedidos de pessoa de confiança ligados ao email: só a conta com esse email pode aceitar/recusar (RPCs `security definer` baseadas em `auth.uid()`/email normalizado, sem expor emails alheios); o dono não consegue marcar um pedido como aceite pela API normal (trigger de proteção).
- Endpoint de cron protegido por segredo.
- Alertas idempotentes por utilizador/dia/etapa.
- Rever retenção/apagamento de dados antes do lançamento.

## Estrutura

```text
public/                 PWA (HTML/CSS/JS, manifest, service worker)
src/escalation.mjs      lógica de estados/escalada
src/check-deadlines.mjs verificação + email configurável
api/                    função Vercel
netlify/functions/      função Netlify
supabase/migrations/    esquema SQL + RLS + consentimento
tests/                  testes Node
.github/workflows/      verificação agendada
```

## Notificações no telemóvel (Web Push)

- **Utilizador:** depois de entrar, em “Notificações neste telemóvel”, tocar em **“Ativar notificações neste telemóvel”** e aceitar a permissão. Depois pode enviar uma **notificação de teste** para si próprio.
- **Pessoa de confiança:** cria conta com o email indicado pelo dono, aceita o pedido em “Pedidos para seres pessoa de confiança” e ativa as notificações na própria conta, com o mesmo botão, quando quiser. Sem links nem tokens temporários.
- **iPhone:** as notificações só funcionam depois de adicionar o site ao ecrã principal e o abrir por esse ícone (iOS 16.4+). Convém fazer esse passo antes de ativar as notificações na conta.
- **Android/Chrome:** funciona diretamente no browser, sem instalar.
- Lembretes vão para as subscrições do utilizador; alertas `contact1`/`contact2` vão para as subscrições da conta da pessoa de confiança que aceitou (`contact_user_id`), com fallback para subscrições antigas ligadas ao contacto. Email, se configurado, é canal adicional. Um evento só fica `sent` se pelo menos um canal enviar; sem canal disponível fica registado no resumo como `skipped_no_channel` e pode enviar mais tarde no mesmo dia se um canal surgir.
- Subscrições expiradas (404/410 do serviço push) são apagadas automaticamente.
- Implementação sem dependências: VAPID (RFC 8292) + encriptação aes128gcm (RFC 8291) em `src/web-push.mjs`, validada contra o vetor oficial da RFC nos testes.
- Limitações: se a pessoa bloquear notificações, trocar de telemóvel/browser ou limpar dados do site, tem de ativar outra vez; notificações podem atrasar ou não ser vistas (não é serviço de emergência).
