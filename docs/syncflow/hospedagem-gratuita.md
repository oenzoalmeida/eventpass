# Avaliação de hospedagem gratuita

Requisitos do SyncFlow: Postgres, um processo de API e **workers contínuos** que fazem polling e heartbeat. Restrição do projeto: custo R$ 0, sem cartão, sem Render, sem reutilizar bancos de produção.

| Tipo de oferta gratuita                                       | Serve para o worker contínuo?                                                                                                             |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Funções serverless (Netlify, Vercel)                          | Não. Sem processo de longa duração; só a API/painel poderiam ir.                                                                          |
| Planos gratuitos de web service com suspensão por inatividade | Parcial. O processo dorme sem tráfego HTTP e o worker para de fazer heartbeat; a recuperação de tarefas depende de outro worker acordado. |
| Postgres gratuito gerenciado (ex.: Neon)                      | Banco sim, com limites de armazenamento/horas de computação e suspensão do banco inativo; não hospeda workers.                            |
| Actions do GitHub                                             | Serve para CI, não para hospedar serviço contínuo.                                                                                        |

Conclusão: **nenhuma opção gratuita sem cartão sustenta, de forma honesta, workers contínuos.** Os termos exatos de cada provedor mudam e **não foram verificados contra as páginas atuais dos provedores nesta entrega**; esta tabela é uma avaliação de categorias, não de preços ou cotas. A entrega recomendada é o repositório no GitHub com Compose, documentação e capturas reais. Nada foi publicado, e o EventPass em produção (AWS) não foi tocado.
