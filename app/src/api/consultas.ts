import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { pedir, PRAZO_LONGO_MS } from './cliente';
import type { paths } from './tipos';

type Ok<R extends keyof paths> = paths[R] extends {
  get: { responses: { 200: { content: { 'application/json': infer T } } } };
}
  ? T
  : never;

type Filtro<R extends keyof paths> = paths[R] extends { get: { parameters: { query?: infer Q } } }
  ? NonNullable<Q>
  : never;

// Chave começa pelo id do paciente. Rota sem paciente fica com o nome dela.
const dePaciente = (paciente: string) => `/api/pacientes/${encodeURIComponent(paciente)}`;

function comQuery(rota: string, query: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [chave, valor] of Object.entries(query)) {
    if (valor !== undefined) params.set(chave, valor);
  }
  const texto = params.toString();
  return texto ? `${rota}?${texto}` : rota;
}

export function usarCatalogo(q: string) {
  return useQuery({
    queryKey: ['catalogo', q],
    queryFn: () => pedir<Ok<'/api/catalogo'>>('GET', comQuery('/api/catalogo', { q })),
  });
}

export function usarFichaDoPaciente(paciente: string) {
  return useQuery({
    queryKey: [paciente, 'ficha'],
    queryFn: () => pedir<Ok<'/api/pacientes/{paciente}'>>('GET', dePaciente(paciente)),
  });
}

export function usarEquipe(paciente: string) {
  return useQuery({
    queryKey: [paciente, 'equipe'],
    queryFn: () => pedir<Ok<'/api/pacientes/{paciente}/equipe'>>('GET', `${dePaciente(paciente)}/equipe`),
  });
}

export function usarRemedios(paciente: string) {
  return useQuery({
    queryKey: [paciente, 'remedios'],
    queryFn: () => pedir<Ok<'/api/pacientes/{paciente}/remedios'>>('GET', `${dePaciente(paciente)}/remedios`),
  });
}

export function usarRemedio(paciente: string, remedio: string) {
  return useQuery({
    queryKey: [paciente, 'remedios', remedio],
    queryFn: () =>
      pedir<Ok<'/api/pacientes/{paciente}/remedios/{remedio}'>>(
        'GET',
        `${dePaciente(paciente)}/remedios/${encodeURIComponent(remedio)}`,
      ),
  });
}

export function usarAlteracoes(paciente: string, remedio: string) {
  return useQuery({
    queryKey: [paciente, 'remedios', remedio, 'alteracoes'],
    queryFn: () =>
      pedir<Ok<'/api/pacientes/{paciente}/remedios/{remedio}/alteracoes'>>(
        'GET',
        `${dePaciente(paciente)}/remedios/${encodeURIComponent(remedio)}/alteracoes`,
      ),
  });
}

// Uma página por vez, do movimento mais novo para o mais antigo.
export function usarMovimentos(paciente: string, remedio: string) {
  return useInfiniteQuery({
    queryKey: [paciente, 'remedios', remedio, 'movimentos'],
    queryFn: ({ pageParam: cursor }) =>
      pedir<Ok<'/api/pacientes/{paciente}/remedios/{remedio}/movimentos'>>(
        'GET',
        comQuery(`${dePaciente(paciente)}/remedios/${encodeURIComponent(remedio)}/movimentos`, { cursor }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ proximo_cursor }) => proximo_cursor ?? undefined,
    select: ({ pages }) => [...new Map(pages.flatMap(({ itens }) => itens).map((item) => [item.id, item])).values()],
  });
}

export function usarDoses(paciente: string, filtro: Filtro<'/api/pacientes/{paciente}/doses'> = {}) {
  return useQuery({
    queryKey: [paciente, 'doses', filtro],
    queryFn: () =>
      pedir<Ok<'/api/pacientes/{paciente}/doses'>>(
        'GET',
        comQuery(`${dePaciente(paciente)}/doses`, filtro),
      ),
  });
}

export function usarRegistros(paciente: string, filtro: Filtro<'/api/pacientes/{paciente}/registros'> = {}) {
  return useQuery({
    queryKey: [paciente, 'registros', filtro],
    queryFn: () =>
      pedir<Ok<'/api/pacientes/{paciente}/registros'>>(
        'GET',
        comQuery(`${dePaciente(paciente)}/registros`, filtro),
      ),
  });
}

// Uma página por vez. Registro novo empurra os outros, e o mesmo pode vir em duas páginas.
export function usarLinhaDoTempo(
  paciente: string,
  filtro: Omit<Filtro<'/api/pacientes/{paciente}/registros'>, 'cursor'>,
) {
  return useInfiniteQuery({
    queryKey: [paciente, 'registros', 'paginas', filtro],
    queryFn: ({ pageParam: cursor }) =>
      pedir<Ok<'/api/pacientes/{paciente}/registros'>>(
        'GET',
        comQuery(`${dePaciente(paciente)}/registros`, { ...filtro, cursor }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ proximo_cursor }) => proximo_cursor ?? undefined,
    select: ({ pages }) => [...new Map(pages.flatMap(({ itens }) => itens).map((item) => [item.id, item])).values()],
  });
}

export function usarResumo(paciente: string, filtro: Filtro<'/api/pacientes/{paciente}/resumo'> = {}) {
  return useQuery({
    queryKey: [paciente, 'resumo', filtro],
    queryFn: () =>
      pedir<Ok<'/api/pacientes/{paciente}/resumo'>>(
        'GET',
        comQuery(`${dePaciente(paciente)}/resumo`, filtro),
      ),
  });
}

export function usarReposicoes(paciente: string) {
  return useQuery({
    queryKey: [paciente, 'reposicoes'],
    queryFn: () => pedir<Ok<'/api/pacientes/{paciente}/reposicoes'>>('GET', `${dePaciente(paciente)}/reposicoes`),
  });
}

// Download, sem hook e sem cache: quem chama decide o que fazer com o arquivo.
export function exportarPaciente(paciente: string): Promise<Ok<'/api/pacientes/{paciente}/exportacao'>> {
  return pedir<Ok<'/api/pacientes/{paciente}/exportacao'>>(
    'GET',
    `${dePaciente(paciente)}/exportacao`,
    undefined,
    PRAZO_LONGO_MS,
  );
}

export function usarPlantao(paciente: string) {
  return useQuery({
    queryKey: [paciente, 'plantao'],
    queryFn: () => pedir<Ok<'/api/pacientes/{paciente}/plantao'>>('GET', `${dePaciente(paciente)}/plantao`),
  });
}
