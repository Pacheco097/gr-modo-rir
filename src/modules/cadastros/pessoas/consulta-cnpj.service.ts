import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

/** Dados de uma empresa vindos da base pública da Receita Federal. */
export interface DadosCnpj {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string | null;
  situacao: string | null;
  uf: string | null;
  municipio: string | null;
  telefone: string | null;
  email: string | null;
  fonte: 'BrasilAPI' | 'CNPJá';
}

/**
 * Consulta CNPJ na base aberta da Receita Federal por serviços públicos gratuitos:
 * BrasilAPI (principal) e CNPJá "open" (reserva). Nenhum dos dois devolve a
 * Inscrição Estadual — ela fica nos cadastros estaduais (SEFAZ/Sintegra).
 */
@Injectable()
export class ConsultaCnpjService {
  private readonly logger = new Logger(ConsultaCnpjService.name);

  async consultar(cnpjEntrada: string): Promise<DadosCnpj> {
    const cnpj = (cnpjEntrada ?? '').replace(/\D/g, '');
    if (!ConsultaCnpjService.cnpjValido(cnpj)) throw new BadRequestException('CNPJ inválido');

    let naoEncontrado = false;
    for (const fonte of [() => this.brasilApi(cnpj), () => this.cnpja(cnpj)]) {
      try {
        const dados = await fonte();
        if (dados) return dados;
        naoEncontrado = true;
      } catch (e) {
        this.logger.warn(`Consulta CNPJ falhou: ${(e as Error).message}`);
      }
    }
    if (naoEncontrado) throw new NotFoundException('CNPJ não encontrado na Receita Federal');
    throw new ServiceUnavailableException('Serviço de consulta de CNPJ indisponível no momento — preencha manualmente');
  }

  private async getJson(url: string): Promise<{ status: number; body: any }> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'User-Agent': 'gr-modo-rir' } });
      const body = r.status === 200 ? await r.json() : null;
      return { status: r.status, body };
    } finally {
      clearTimeout(t);
    }
  }

  /** null = CNPJ não existe; exceção = serviço com problema. */
  private async brasilApi(cnpj: string): Promise<DadosCnpj | null> {
    const { status, body: b } = await this.getJson(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`);
    if (status === 404) return null;
    if (status !== 200 || !b) throw new Error(`BrasilAPI HTTP ${status}`);
    const tel = String(b.ddd_telefone_1 || '').replace(/\D/g, '');
    return {
      cnpj,
      razaoSocial: String(b.razao_social || '').trim(),
      nomeFantasia: b.nome_fantasia ? String(b.nome_fantasia).trim() : null,
      situacao: b.descricao_situacao_cadastral || null,
      uf: b.uf || null,
      municipio: b.municipio ? ConsultaCnpjService.titulo(String(b.municipio)) : null,
      telefone: tel ? ConsultaCnpjService.fmtTelefone(tel) : null,
      email: b.email ? String(b.email).toLowerCase() : null,
      fonte: 'BrasilAPI',
    };
  }

  private async cnpja(cnpj: string): Promise<DadosCnpj | null> {
    const { status, body: b } = await this.getJson(`https://open.cnpja.com/office/${cnpj}`);
    if (status === 404) return null;
    if (status !== 200 || !b) throw new Error(`CNPJá HTTP ${status}`);
    const fone = Array.isArray(b.phones) && b.phones[0] ? `${b.phones[0].area || ''}${b.phones[0].number || ''}` : '';
    return {
      cnpj,
      razaoSocial: String(b.company?.name || '').trim(),
      nomeFantasia: b.alias ? String(b.alias).trim() : null,
      situacao: b.status?.text ? String(b.status.text).toUpperCase() : null,
      uf: b.address?.state || null,
      municipio: b.address?.city || null,
      telefone: fone ? ConsultaCnpjService.fmtTelefone(fone.replace(/\D/g, '')) : null,
      email: Array.isArray(b.emails) && b.emails[0]?.address ? String(b.emails[0].address).toLowerCase() : null,
      fonte: 'CNPJá',
    };
  }

  private static titulo(s: string): string {
    const minusculas = ['de', 'da', 'do', 'das', 'dos', 'e'];
    return s
      .toLowerCase()
      .split(' ')
      .map((p, i) => (i > 0 && minusculas.includes(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
      .join(' ');
  }

  private static fmtTelefone(d: string): string {
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    return d;
  }

  /** Valida os dígitos verificadores do CNPJ. */
  static cnpjValido(c: string): boolean {
    if (!/^\d{14}$/.test(c) || /^(\d)\1{13}$/.test(c)) return false;
    const calc = (base: string) => {
      const pesos = base.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
      const soma = base.split('').reduce((s, d, i) => s + Number(d) * pesos[i], 0);
      const r = soma % 11;
      return r < 2 ? 0 : 11 - r;
    };
    const d1 = calc(c.slice(0, 12));
    const d2 = calc(c.slice(0, 12) + d1);
    return c.endsWith(`${d1}${d2}`);
  }
}
