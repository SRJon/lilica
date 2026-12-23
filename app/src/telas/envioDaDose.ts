import type { EnvioNaFila } from '../api/fila';
import type { components } from '../api/tipos';

type EnvioDeDose = components['schemas']['EnvioDeDose'];
type DosePrevista = { prescricao_id: string; prevista_para?: string };

export function rotaDasDoses(paciente: string): string {
  return `/api/pacientes/${encodeURIComponent(paciente)}/doses`;
}

export function corpoDaDose(envio: EnvioNaFila): EnvioDeDose {
  return envio.corpo as EnvioDeDose;
}

// O último envio desta dose que só este aparelho conhece, ou que a tela ainda não releu. O recusado não conta.
export function envioDaDose(pendentes: EnvioNaFila[], dose: DosePrevista, paciente: string): EnvioNaFila | undefined {
  return pendentes.findLast((envio) => {
    if (envio.situacao === 'recusado' || envio.rota !== rotaDasDoses(paciente)) return false;
    const { prescricao_id, prevista_para } = corpoDaDose(envio);
    return prescricao_id === dose.prescricao_id && prevista_para === dose.prevista_para;
  });
}
