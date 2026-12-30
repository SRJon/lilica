import type { components } from '../api/tipos';
import { diaEHora, horaCurta, somarDias } from '../formato/tempo';
import { diaEscrito, type Contexto } from './Historico';
import type { DoseParaRegistrar } from './FolhaDeDose';

type Esquemas = components['schemas'];
export type Parada = Esquemas['ResumoDaParada'];
export type ParadaDaFicha = Esquemas['Parada'];
export type RemedioParado = Esquemas['RemedioParado'];

// O servidor de antes não manda estes campos, e o app novo pode encontrá-lo numa volta de versão.
export function paradosDe(lista: Pick<Esquemas['ListaDeRemedios'], 'parados'> | undefined): RemedioParado[] {
  return lista?.parados ?? [];
}
export function paradaDe({ parada }: Pick<Esquemas['FichaDoRemedio'], 'parada'>): ParadaDaFicha | null {
  return parada ?? null;
}
export function semRegistroDe({ sem_registro }: Pick<Esquemas['FichaDoRemedio'], 'sem_registro'>): Esquemas['DoseDoDia'][] {
  return sem_registro ?? [];
}
export function conferirPorParada(dose: DoseParaRegistrar): boolean {
  return 'conferir_por' in dose && dose.conferir_por === 'parada';
}

export function dentroDoPrazo({ desfazer_ate }: Parada, agora: string): boolean {
  return Date.parse(agora) <= Date.parse(desfazer_ate);
}

// às 10h05, ontem às 10h05, em 28 de dezembro, às 10h05
export function quandoParou({ parado_em }: Parada, { fuso, hoje }: Pick<Contexto, 'fuso' | 'hoje'>): string {
  const { dia, hora } = diaEHora(parado_em, fuso);
  const as = `às ${horaCurta(hora)}`;
  if (dia === hoje) return as;
  return dia === somarDias(hoje, -1) ? `ontem, ${as}` : `em ${diaEscrito(dia, hoje)}, ${as}`;
}
