import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PerfilAcesso } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../database/prisma.service';

/**
 * Garante que existam administradores com acesso ao sistema.
 *
 * Roda a cada subida da API, independentemente do comando de início
 * (entrypoint do Docker, `node dist/main` etc.). Só CRIA o usuário quando ele
 * não existe — nunca sobrescreve a senha de um usuário existente, então trocas
 * de senha feitas pela tela são preservadas.
 *
 * Garante dois administradores (quando diferentes):
 *  1. o definido por variável de ambiente (ADMIN_INICIAL_EMAIL / ADMIN_INICIAL_SENHA), se houver;
 *  2. o administrador padrão abaixo (senha guardada aqui apenas como hash bcrypt),
 *     que serve de acesso de recuperação.
 */
@Injectable()
export class AdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminBootstrapService.name);

  private static readonly EMAIL_PADRAO = 'administrador@modorir.com.br';
  private static readonly HASH_PADRAO = '$2a$10$pFcShfmJ8Gh.rl8gtSQxnubCuPcqe6IydXHs7Uzrdv2GV3O.6mTEa';

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    const emailEnv = (process.env.ADMIN_INICIAL_EMAIL || '').trim().toLowerCase();
    const senhaEnv = process.env.ADMIN_INICIAL_SENHA;
    if (emailEnv && senhaEnv) {
      await this.garantirAdmin(emailEnv, () => bcrypt.hash(senhaEnv, 10));
    }
    if (emailEnv !== AdminBootstrapService.EMAIL_PADRAO) {
      await this.garantirAdmin(AdminBootstrapService.EMAIL_PADRAO, async () => AdminBootstrapService.HASH_PADRAO);
    }
  }

  private async garantirAdmin(email: string, gerarHash: () => Promise<string>): Promise<void> {
    try {
      const existente = await this.prisma.usuario.findUnique({ where: { email } });
      if (existente) return;
      await this.prisma.usuario.create({
        data: {
          nome: 'ADMINISTRADOR',
          email,
          perfil: PerfilAcesso.ADMINISTRADOR,
          senhaHash: await gerarHash(),
          ativo: true,
          createdBy: 'sistema',
        },
      });
      this.logger.log(`Administrador criado: ${email}`);
    } catch (err) {
      // Nunca impede a API de subir por causa disso.
      this.logger.error(`Falha ao garantir administrador ${email}: ${(err as Error).message}`);
    }
  }
}
