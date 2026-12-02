# Repara, Reutiliza, Prolonga: site com admin e IA grátis (Cloudflare)

## O que é cada coisa

| Ficheiro | Para que serve |
|---|---|
| `public/index.html` | O site todo (guias, diagnóstico, reparações, direito à reparação, sobre, admin) |
| `public/data/*.json` | Os dados iniciais: guias, preços, oficinas |
| `public/img/` | Fotos iniciais (começa vazia) |
| `worker.js` | O servidor: login do admin, guarda alterações e fotos, faz de ponte para as IAs |
| `wrangler.jsonc` | A configuração do projeto no Cloudflare |

## Deploy no iPad, só com o Chrome (recomendado para a apresentação)

Usa o `repara-pages.zip`. É um único ficheiro e não precisa de terminal nem de GitHub.

1. Guarda o `repara-pages.zip` na app Ficheiros do iPad.
2. No Chrome, abre dash.cloudflare.com e cria uma conta grátis (ou entra).
3. Vai a Workers & Pages, Create application, e procura a opção Pages com carregar ficheiros ("Drag and drop your files" ou "Upload assets"). Se só aparecer Workers, procura o link "Looking to deploy Pages?".
4. Dá o nome `repara-reutiliza-prolonga` ao projeto, escolhe o ficheiro `repara-pages.zip` na app Ficheiros (no iPad toca em Escolher ficheiro, não arrastes) e carrega em Deploy.
5. Quando acabar, abre o endereço `.pages.dev`. O site já funciona, com os 9 guias, preços e oficinas.
6. Para o admin e a IA, no projeto vai a Settings. Junta um KV namespace com o nome `CONTENT` (cria-o antes em Storage & Databases, KV), uma ligação Workers AI com o nome `AI` e um segredo `ADMIN_PASSWORD` com a tua palavra-passe.
7. Faz um novo deploy (carrega no mesmo zip outra vez) para as ligações entrarem em vigor.
8. Abre `o-teu-endereço/#admin`, entra, e no separador IA carrega em Testar no Workers AI.

Faz isto um dia antes da apresentação e abre o site no próprio iPad. Se o passo 6 e 7 te complicarem, o site funciona na mesma sem eles, só sem admin e sem IA.

## Pages ou Worker? Usa um Worker

Cloudflare recomenda Workers (com ficheiros estáticos) para projetos novos. O Pages continua a funcionar, mas é o produto mais antigo. Como o teu site precisa de servidor (admin, KV, IA), um Worker é o caminho certo e é só um projeto.

O único motivo para usares Pages é não quereres terminal nem GitHub: o Pages deixa arrastar um zip no painel. Por isso levas dois pacotes:

- `repara-worker.zip` (recomendado): precisa de terminal OU de um repositório GitHub.
- `repara-pages.zip` (alternativa sem terminal): arrastas no painel do Pages. O `worker.js` vai lá dentro com o nome `_worker.js`. Não consegui testar o Pages a sério, só o código do servidor com simulações, por isso se falhar usa o Worker.

## Opção A: Worker pelo terminal (10 minutos)

Precisas de Node instalado (nodejs.org) e conta Cloudflare grátis.

1. Abre um terminal na pasta do projeto (a que tem o `wrangler.jsonc`).
2. `npx wrangler login` e autoriza no browser.
3. Cria o KV (onde ficam as alterações): `npx wrangler kv namespace create CONTENT`. Copia o `id` que aparece e cola no `wrangler.jsonc`, no sítio de `COLA_AQUI_O_ID_DO_KV`.
4. `npx wrangler deploy`. No fim mostra o endereço do site (termina em `workers.dev`).
5. Cria a palavra-passe do admin: `npx wrangler secret put ADMIN_PASSWORD` e escreve a palavra-passe que quiseres (grande, a sério).
6. Abre `o-teu-endereço/#admin`, entra, e vai ao separador **IA**.

Para mudar o site mais tarde (por exemplo o `index.html`), repete o `npx wrangler deploy`. As alterações feitas no admin ficam no KV e não se perdem com o deploy.

## Opção B: Worker a partir do GitHub (sem terminal)

1. Põe a pasta do projeto num repositório GitHub.
2. No painel Cloudflare: Workers & Pages, criar, importar repositório. Escolhe o repositório. Os comandos de build podem ficar vazios.
3. Cria o KV no painel (Storage & Databases, KV, criar namespace `CONTENT`) e cola o id no `wrangler.jsonc` do repositório.
4. Depois do primeiro deploy, no Worker vai a Settings, Variables and Secrets e cria o segredo `ADMIN_PASSWORD`.

Os nomes dos menus mudam de vez em quando, procura pelo equivalente.

## Opção C: Pages por arrastar o zip

1. Painel Cloudflare, Workers & Pages, criar, Pages, Upload assets. Arrasta o `repara-pages.zip`.
2. No projeto, Settings, Bindings (ou Functions): junta um **KV namespace** com o nome `CONTENT` (cria o namespace antes), um **Workers AI** com o nome `AI`, e um segredo `ADMIN_PASSWORD`.
3. Faz um novo deploy para os bindings entrarem em vigor.

## Usar o admin

- **Guias, Preços, Oficinas:** editas como antes. As alterações aparecem logo para ti, com um aviso amarelo.
- **Publicar:** guarda tudo no servidor (dados e fotos novas) e passa a aparecer para toda a gente.
- **Ficheiros:** editas diretamente o JSON de cada ficheiro. O servidor valida o formato. O botão Repor volta ao ficheiro que foi publicado com o site. Também podes apagar fotos.
- **IA:** ligas e desligas, escolhes a ordem dos fornecedores, o modelo de cada um, guardas as chaves, defines limites e carregas em Testar.
- **Exportar:** continua a existir, descarrega um zip com tudo.
- A palavra-passe não se muda no site, muda-se no Cloudflare (repetir o passo do segredo). Mudá-la faz sair todas as sessões.

## IA sem pagar

O servidor tenta os fornecedores ativos pela ordem que definires. Se um falhar ou acabarem os pedidos grátis dele, passa ao seguinte.

| Fornecedor | Chave | Grátis (confirma sempre na tua conta, isto muda) |
|---|---|---|
| Cloudflare Workers AI | Não precisa | 10 000 neurons por dia. O modelo por defeito gasta cerca de 100 a 150 por resposta curta, ou seja, dezenas de respostas por dia. Acabado o limite dá erro, não cobra, no plano grátis |
| Google Gemini | aistudio.google.com/apikey | Camada grátis sem cartão, limites por minuto e por dia que vês no AI Studio. A Google pode usar o texto para melhorar produtos |
| Groq | console.groq.com/keys | Camada grátis com limites por minuto e por dia (na altura cerca de 1000 pedidos por dia, não confirmei na conta) |
| OpenRouter | openrouter.ai/keys | Só modelos com `:free` no nome, limites baixos (cerca de 50 por dia sem pagar, fonte de terceiros) |
| Outro | a do serviço | Qualquer serviço compatível com a API da OpenAI |

Ordem sugerida: Workers AI primeiro (não precisa de nada), Gemini a seguir, Groq depois.

Os nomes de modelos por defeito são os que encontrei na pesquisa. Os fornecedores mudam os modelos grátis com frequência, por isso se o Testar falhar, é o primeiro sítio a ver: troca o nome do modelo no admin.

Limites do site: tens por defeito 15 pedidos por pessoa e 150 no total por dia, editáveis. Cada pedido gasta 2 escritas das 1000 escritas diárias grátis do KV, por isso o máximo real são uns 400 por dia, e as tuas edições no admin também gastam escritas.

Privacidade: o texto que o visitante escreve (o aparelho e a avaria) vai para o fornecedor de IA. Nos planos grátis alguns usam isso para treinar. Não escrevas nada pessoal nas tuas demonstrações.

## Segurança, a sério

- A palavra-passe e as chaves nunca estão no site. As chaves ficam guardadas no KV em texto simples e só o servidor as lê. Quem tiver acesso à tua conta Cloudflare vê-las, como com qualquer segredo.
- O login bloqueia depois de 8 tentativas falhadas por hora e por IP. Usa uma palavra-passe comprida.
- O pedido de IA só aceita pedidos feitos a partir do próprio site, mas um programa fora do browser consegue falsificar isso. O limite diário é a proteção real, por isso mantém-no baixo.

## O que testei e o que não testei

Testei com simulações: o `worker.js` (login, tokens, limites, fallback entre fornecedores, validação de ficheiros e fotos, chave nunca devolvida) e o site com um browser automático ligado a esse servidor (publicar guias e fotos, editar ficheiros, configurar a IA, modo sem servidor). Os acentos estão corrigidos: o ficheiro não tinha a declaração UTF-8.

Não testei no Cloudflare a sério (não tenho conta): o deploy, o KV e o Workers AI reais, nem o Pages. Os nomes de modelos e os limites grátis podem estar desatualizados. Faz o deploy e usa o botão Testar de cada fornecedor antes de mostrares o site.

## Sem Cloudflare

Se alojares o `public/` num alojamento estático qualquer, o site funciona na mesma, mas sem login, sem Publicar e sem IA. O admin trabalha só no teu browser e exportas o zip.
