-- Cadastros: tipos Fornecedor e Corretora (existiam na tela, mas não no banco)
ALTER TYPE "PessoaTipo" ADD VALUE IF NOT EXISTS 'FORNECEDOR';
ALTER TYPE "PessoaTipo" ADD VALUE IF NOT EXISTS 'CORRETORA';
