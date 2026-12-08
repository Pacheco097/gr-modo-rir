import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

/** Dados de uma empresa vindos da base pública da Receita Federal (+ IE do Sintegra/CCC). */
export interface DadosCnpj {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string | null;
  situacao: string | null;
  uf: string | null;
  municipio: string | null;
  telefone: string | null;
  email: string | null;
  /** Inscrição Estadual ativa no estado da empresa (quando a fonte informa). */
  inscricaoEstadual: string | null;
  /**
   * Situação da consulta da IE (só o CNPJ.ws/Sintegra informa):
   *  - ENCONTRADA: IE preenchida;
   *  - SEM_IE: a fonte respondeu e a empresa não tem IE registrada (ex.: isenta, serviços);
   *  - INDISPONIVEL: a fonte não respondeu agora (limite de 3 consultas/min) — tentar de novo em ieTentarEmSeg.
   */
  ieStatus: 'ENCONTRADA' | 'SEM_IE' | 'INDISPONIVEL';
  ieTentarEmSeg: number | null;
  fontes: string[];
}

type Parcial = Partial<Omit<DadosCnpj, 'cnpj' | 'fontes' | 'ieStatus' | 'ieTentarEmSeg'>> & { fonte: string };

/**
 * Consulta CNPJ em três serviços públicos gratuitos AO MESMO TEMPO e junta o
 * melhor de cada um:
 *  - CNPJ.ws (publica.cnpj.ws): traz Inscrição Estadual, telefone e e-mail (limite 3/min);
 *  - BrasilAPI: rápida e sem limite prático;
 *  - CNPJá open: reserva.
 * Resultado fica em cache por 24 h (consulta repetida é instantânea).
 */
@Injectable()
export class ConsultaCnpjService {
  private readonly logger = new Logger(ConsultaCnpjService.name);
  private readonly cache = new Map<string, { em: number; dados: DadosCnpj }>();
  /** Resposta do CNPJ.ws guardada à parte (é a fonte escassa: 3 consultas/min). */
  private readonly cacheWs = new Map<string, { em: number; dados: Parcial | null }>();
  /** Enquanto o CNPJ.ws estiver limitando (HTTP 429), não gasta chamada nele. */
  private wsBloqueadoAte = 0;
  private static readonly CACHE_MS = 24 * 60 * 60 * 1000;
  private static readonly TIMEOUT_MS = 6000;

  async consultar(cnpjEntrada: string): Promise<DadosCnpj> {
    const cnpj = (cnpjEntrada ?? '').replace(/\D/g, '');
    if (!ConsultaCnpjService.cnpjValido(cnpj)) throw new BadRequestException('CNPJ inválido');

    const emCache = this.cache.get(cnpj);
    if (emCache && Date.now() - emCache.em < ConsultaCnpjService.CACHE_MS) return emCache.dados;

    const resultados = await Promise.allSettled([this.cnpjWsComCache(cnpj), this.brasilApi(cnpj), this.cnpja(cnpj)]);
    const wsRespondeu = resultados[0].status === 'fulfilled';
    const ok: Parcial[] = [];
    let naoEncontrado = 0;
    for (const r of resultados) {
      if (r.status === 'fulfilled') {
        if (r.value) ok.push(r.value);
        else naoEncontrado++;
      } else {
        this.logger.warn(`Consulta CNPJ: ${(r.reason as Error)?.message ?? r.reason}`);
      }
    }
    if (!ok.length) {
      if (naoEncontrado) throw new NotFoundException('CNPJ não encontrado na Receita Federal');
      throw new ServiceUnavailableException('Serviço de consulta de CNPJ indisponível no momento — preencha manualmente');
    }

    // Junta: para cada campo, o primeiro valor preenchido (ordem: CNPJ.ws, BrasilAPI, CNPJá).
    const primeiro = <K extends keyof Parcial>(k: K) => ok.map((p) => p[k]).find((v) => v !== undefined && v !== null && v !== '') ?? null;
    const dados: DadosCnpj = {
      cnpj,
      razaoSocial: String(primeiro('razaoSocial') ?? ''),
      nomeFantasia: (primeiro('nomeFantasia') as string) ?? null,
      situacao: (primeiro('situacao') as string) ?? null,
      uf: (primeiro('uf') as string) ?? null,
      municipio: (primeiro('municipio') as string) ?? null,
      telefone: (primeiro('telefone') as string) ?? null,
      email: (primeiro('email') as string) ?? null,
      inscricaoEstadual: (primeiro('inscricaoEstadual') as string) ?? null,
      ieStatus: 'INDISPONIVEL',
      ieTentarEmSeg: null,
      fontes: ok.map((p) => p.fonte),
    };
    if (dados.inscricaoEstadual) dados.ieStatus = 'ENCONTRADA';
    else if (wsRespondeu) dados.ieStatus = 'SEM_IE';
    else dados.ieTentarEmSeg = Math.max(5, Math.ceil((this.wsBloqueadoAte - Date.now()) / 1000) + 1);
    // Só guarda em cache resultado definitivo (o CNPJ.ws respondeu) — senão tenta de novo na próxima.
    if (dados.ieStatus !== 'INDISPONIVEL') this.cache.set(cnpj, { em: Date.now(), dados });
    if (this.cache.size > 2000) this.cache.clear();
    return dados;
  }

  private async getJson(url: string): Promise<{ status: number; body: any; retryAfter: number | null }> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ConsultaCnpjService.TIMEOUT_MS);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'User-Agent': 'gr-modo-rir' } });
      const body = r.status === 200 ? await r.json() : null;
      const ra = Number(r.headers.get('retry-after'));
      return { status: r.status, body, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null };
    } finally {
      clearTimeout(t);
    }
  }

  /** CNPJ.ws com cache próprio e respeitando o limite (Retry-After). */
  private async cnpjWsComCache(cnpj: string): Promise<Parcial | null> {
    const c = this.cacheWs.get(cnpj);
    if (c && Date.now() - c.em < ConsultaCnpjService.CACHE_MS) return c.dados;
    if (Date.now() < this.wsBloqueadoAte) throw new Error('CNPJ.ws em limite de consultas');
    const dados = await this.cnpjWs(cnpj);
    if (this.cacheWs.size > 2000) this.cacheWs.clear();
    this.cacheWs.set(cnpj, { em: Date.now(), dados });
    return dados;
  }

  /** CNPJ.ws — única gratuita que traz a Inscrição Estadual. null = CNPJ não existe. */
  private async cnpjWs(cnpj: string): Promise<Parcial | null> {
    const { status, body: b, retryAfter } = await this.getJson(`https://publica.cnpj.ws/cnpj/${cnpj}`);
    if (status === 404) return null;
    if (status === 429) {
      this.wsBloqueadoAte = Date.now() + (retryAfter && retryAfter > 0 ? retryAfter : 60) * 1000;
      throw new Error(`CNPJ.ws limite de consultas (aguardar ${retryAfter ?? 60}s)`);
    }
    if (status !== 200 || !b?.estabelecimento) throw new Error(`CNPJ.ws HTTP ${status}`);
    const e = b.estabelecimento;
    const uf: string | null = e.estado?.sigla ?? null;
    const ies: Array<{ inscricao_estadual: string; ativo: boolean; estado?: { sigla?: string } }> = e.inscricoes_estaduais ?? [];
    const ie =
      ies.find((i) => i.ativo && i.estado?.sigla === uf) ??
      ies.find((i) => i.ativo) ??
      ies.find((i) => i.estado?.sigla === uf) ??
      null;
    const tel = `${e.ddd1 ?? ''}${e.telefone1 ?? ''}`.replace(/\D/g, '');
    return {
      fonte: 'CNPJ.ws',
      razaoSocial: b.razao_social ? String(b.razao_social).trim() : undefined,
      nomeFantasia: e.nome_fantasia ? String(e.nome_fantasia).trim() : null,
      situacao: e.situacao_cadastral ? String(e.situacao_cadastral).toUpperCase() : null,
      uf,
      municipio: e.cidade?.nome ?? null,
      telefone: tel ? ConsultaCnpjService.fmtTelefone(tel) : null,
      email: e.email ? String(e.email).toLowerCase() : null,
      inscricaoEstadual: ie?.inscricao_estadual ?? null,
    };
  }

  private async brasilApi(cnpj: string): Promise<Parcial | null> {
    const { status, body: b } = await this.getJson(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`);
    if (status === 404) return null;
    if (status !== 200 || !b) throw new Error(`BrasilAPI HTTP ${status}`);
    const tel = String(b.ddd_telefone_1 || '').replace(/\D/g, '');
    return {
      fonte: 'BrasilAPI',
      razaoSocial: b.razao_social ? String(b.razao_social).trim() : undefined,
      nomeFantasia: b.nome_fantasia ? String(b.nome_fantasia).trim() : null,
      situacao: b.descricao_situacao_cadastral || null,
      uf: b.uf || null,
      municipio: b.municipio ? ConsultaCnpjService.titulo(String(b.municipio)) : null,
      telefone: tel ? ConsultaCnpjService.fmtTelefone(tel) : null,
      email: b.email ? String(b.email).toLowerCase() : null,
    };
  }

  private async cnpja(cnpj: string): Promise<Parcial | null> {
    const { status, body: b } = await this.getJson(`https://open.cnpja.com/office/${cnpj}`);
    if (status === 404) return null;
    if (status !== 200 || !b) throw new Error(`CNPJá HTTP ${status}`);
    const fone = Array.isArray(b.phones) && b.phones[0] ? `${b.phones[0].area || ''}${b.phones[0].number || ''}` : '';
    return {
      fonte: 'CNPJá',
      razaoSocial: b.company?.name ? String(b.company.name).trim() : undefined,
      nomeFantasia: b.alias ? String(b.alias).trim() : null,
      situacao: b.status?.text ? String(b.status.text).toUpperCase() : null,
      uf: b.address?.state || null,
      municipio: b.address?.city || null,
      telefone: fone ? ConsultaCnpjService.fmtTelefone(fone.replace(/\D/g, '')) : null,
      email: Array.isArray(b.emails) && b.emails[0]?.address ? String(b.emails[0].address).toLowerCase() : null,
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
