# Pacote 03 — Equipes do Dia, Guia × Chefe de Congá e controles extraordinários

## Estado
**Somente branch de desenvolvimento.** A migração ainda NÃO foi aplicada ao Supabase de produção e NENHUMA implantação foi feita na Vercel.

Branch: feature/barquinha-atendimentos-pacote-03-equipes-20261129
Migração: migrations/20261129_pacote03_equipes_chefe_conga_desenvolvedor.sql
Teste novo: tests/attendance-package03.test.mjs

## Funcionalidades

### 1. Equipes do Dia
- Nova aba **Equipes do Dia**, com seleção de data.
- Categorias: **Aparelho**, **Guia**, **Chefe de Congá**, **Assistente**, **Doutrinador**, **Recepcionista** e **Auxiliar de recepção**.
- Cada categoria permite incluir múltiplos nomes na escala e retirar nomes da escala sem excluir a pessoa ou o Guia.
- Guia selecionado a partir do cadastro de Guias; as demais funções selecionam trabalhadores ativos do banco próprio.
- O cadastro próprio de trabalhadores pode importar automaticamente usuários ativos e pacientes classificados como trabalhadores na primeira migração, além de permitir inclusão, alteração de nome e ativação/inativação manual.
- Funções do dia são **independentes da identificação de quem recebe o Guia**.

### 2. Chefe de Congá vinculado ao Guia
- Aba **Guias**: novo campo "Chefe de Congá — trabalhador que recebe o Guia".
- Seleção diretamente do cadastro de trabalhadores, com integridade referencial.
- Vínculo salvo no Guia até ser alterado, independentemente da escala de Aparelhos, Assistentes, Doutrinadores ou Recepção.
- Na Equipe do Dia, ao listar um Guia, o sistema mostra quem está cadastrado para recebê-lo.
- Mantidos os vínculos legados de trabalhadores auxiliares por Guia, sem confundi-los com o novo campo.

### 3. Desenvolvedor: excluir atendimento manualmente
- Novo papel específico **desenvolvedor** em Atendimentos (sem promoção automática de nenhum usuário).
- A ficha de cada paciente exibirá a área de exclusão manual apenas a quem estiver expressamente autorizado como desenvolvedor.
- Pode excluir logicamente um atendimento do dia ou histórico, mediante motivo obrigatório (5–300 caracteres).
- Atendimento sai das filas e de relatórios oficiais, mas continua no banco, com quem, quando, motivo e conteúdo antes/depois da operação. Cadastro e foto do paciente não são excluídos.
- A exclusão ordinária de atendimentos do dia continua sob as regras existentes de recepção.

### 4. Reabertura manual
- Depois de Finalizar os Atendimentos, **administrador ou desenvolvedor** poderá clicar em "Reabrir atendimentos de hoje".
- A operação exige motivo (5–300 caracteres), registra auditoria e restaura a abertura do expediente de **hoje**.
- A reabertura não muda a data. A autorização especial para chegadas após 17h está temporariamente dispensada; somente a exigência de expediente aberto permanece.
- Dias históricos não podem ser reabertos por essa ação para evitar lançamentos retroativos sem controle.
- Um dia reaberto poderá ser encerrado novamente, preservando a trilha de reabertura.

### 5. Contador de pacientes
- Acima da lista de pacientes é exibido o total de **cadastros únicos**, que não varia conforme o filtro por nome.
- Quando houver pesquisa, também é mostrada a quantidade de pacientes encontrados.

## Segurança e compatibilidade
- Tabelas novas, RLS, índices, FKs e funções protegidas por autenticação/permite; nenhuma exclusão física de paciente/Guia/visita no servidor.
- O acesso Desenvolvedor **ainda não foi atribuído**: o responsável pelo banco deverá identificar a conta exata e efetuar a atribuição explícita antes da homologação da função. Não promover contas por aproximação.
- Não altera permissões nem dados de Projetos Barquinha.
- Sem login de paciente.
- Registros de Equipes do Dia são por data; alterações não modificam o histórico de atendimentos.
- A função de Chefe de Congá é um vínculo persistente do Guia; a categoria Chefe de Congá na equipe é uma escala independente.

## Checklist antes da publicação
1. Revisar a migração e as permissões do banco em ambiente de testes.
2. Conferir GitHub Actions: testes do Pacote 03 e build da Plataforma.
3. Fazer backup dos registros do Supabase e confirmar o volume de pacientes, Guias e visitas.
4. Definir e aprovar explicitamente **qual usuário** receberá a função de Desenvolvedor.
5. Escolher uma janela fora de operação; aplicar a migração do Pacote 03 e publicar esta revisão consolidada na Vercel.
6. Verificar status READY, SHA da implantação e domínio principal.
7. Testar com contas reais autorizadas: escalar cada uma das sete funções, vincular um Guia a um Chefe de Congá, manter a separação da escala, contar pacientes, abrir/encerrar e reabrir expediente (com auditoria), excluir apenas registro de teste através de conta Desenvolvedor, negar acesso comum a operações privilegiadas.
8. Confirmar que os Projetos e os atendimentos existentes continuam acessíveis.

**Observação:** os testes automatizados verificam a interface, os contratos das funções e os controles por papel. A migração não foi aplicada à produção, portanto execução real com autenticação/RLS ainda requer homologação.
