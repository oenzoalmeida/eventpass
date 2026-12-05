# Hospedagem da demonstração

Demonstração pública: https://syncflow-demo-oe-bzgygpc9h0hub0h5.brazilsouth-01.azurewebsites.net

## Desenho

| Parte          | Serviço                                     | Detalhe                                                          |
| -------------- | ------------------------------------------- | ---------------------------------------------------------------- |
| API e painel   | Azure App Service (plano Free F1, Linux)    | Node 22, região Brazil South, HTTPS obrigatório, TLS 1.2+        |
| Banco de dados | Neon (plano Free), região sa-east-1         | Postgres, conexão com TLS (`DATABASE_SSL=true`)                  |
| Código em uso  | Pacote `syncflow-demo.zip` (release GitHub) | `WEBSITE_RUN_FROM_PACKAGE`; gerado por `scripts/package-demo.sh` |

O pacote contém a API compilada, o painel já construído e as dependências de produção. Nenhum segredo vai no pacote. A URL do banco fica só nas configurações do aplicativo no Azure.

## Worker embutido sob demanda

O plano gratuito do Neon limita as horas de computação por mês, e um worker que consulta o banco o tempo todo as consumiria. Por isso a demonstração roda com `EMBEDDED_WORKER=true`:

- o worker nasce dentro do processo da API quando uma tarefa é criada;
- processa a fila e se desliga depois de alguns segundos ociosos (`EMBEDDED_WORKER_IDLE_SECONDS`);
- para tarefas agendadas, um temporizador o reinicia na hora marcada;
- com o worker parado, o painel mostra o worker como "parado". Isso é o comportamento esperado.

O mesmo código roda como processo separado (`npm run worker -w @syncflow/api`) fora da demonstração.

## Modo de demonstração pública

Com `DEMO_PUBLIC=true`:

- existe uma organização `demo` com duas contas públicas (operador e leitor), mostradas na tela de login;
- troca de senha, criação de usuários e chaves de API ficam bloqueadas (HTTP 403, `disabled_in_demo`);
- tarefas da demonstração são apagadas após `DEMO_RETENTION_HOURS` (padrão 6 h).

Não coloque dados reais na demonstração: qualquer visitante pode entrar com as contas públicas.

## Configurações do aplicativo

`NODE_ENV=production`, `API_PORT`, `WEBSITES_PORT`, `API_HOST=0.0.0.0`, `WEB_DIST`, `WEB_ORIGIN`, `DB_AUTO_MIGRATE=true`, `DATABASE_URL`, `DATABASE_SSL=true`, `DEMO_PUBLIC=true`, `EMBEDDED_WORKER=true`, `WEBSITE_RUN_FROM_PACKAGE`. Comando de inicialização: `node apps/api/dist/server.js`.

## Limites do plano gratuito

- O App Service Free F1 não tem "always on": depois de ficar parado, a primeira requisição pode demorar (inicialização a frio de dezenas de segundos, e mais na primeira implantação).
- Cota de 60 minutos de CPU por dia e cota diária de saída de rede. Ao esgotar, o serviço fica indisponível até a renovação.
- O banco Neon Free suspende por inatividade; a primeira consulta depois disso é mais lenta.
- Um único processo. A demonstração não prova escala nem alta disponibilidade. Os experimentos de concorrência estão em `experimentos.md`.
