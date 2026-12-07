import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Identifica o usuário autor de uma ação (alimenta createdBy/updatedBy e a
 * trilha de auditoria, ex.: BoletaHistorico e "última edição" da boleta).
 *
 * Ordem: usuário autenticado pelo JWT (nome, senão e-mail) → header `x-user`
 * (legado) → AUDITORIA_USUARIO_PADRAO → 'sistema'.
 */
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const request = ctx.switchToHttp().getRequest();
  const user = request.user as { nome?: string; email?: string } | undefined;
  const doJwt = (user?.nome || user?.email || '').trim();
  if (doJwt) return doJwt;
  const header = request.headers['x-user'];
  if (typeof header === 'string' && header.trim().length > 0) {
    return header.trim();
  }
  return process.env.AUDITORIA_USUARIO_PADRAO ?? 'sistema';
});
