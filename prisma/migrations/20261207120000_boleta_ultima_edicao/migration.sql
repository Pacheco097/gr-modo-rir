-- Boleta: registro da última edição (após sair do Rascunho)
ALTER TABLE "boletas" ADD COLUMN "ultimaEdicaoEm" TIMESTAMP(3);
ALTER TABLE "boletas" ADD COLUMN "ultimaEdicaoPor" TEXT;
ALTER TABLE "boletas" ADD COLUMN "ultimaEdicaoCampos" TEXT;
