import { useState } from 'react';
import { usarPaciente } from '../api/cliente';
import { usarDoses } from '../api/consultas';
import { Estado } from '../componentes/Estado';
import { Texto } from '../componentes/Texto';
import { diaEHora } from '../formato/tempo';
import { ConteudoDoConflito } from './Conflito';

const SEM_VAZIO = { quando: () => false, titulo: '', frase: '' };

interface ConflitoDoRegistroProps {
  id: string;
  dose: { prescricao_id: string | null; prevista_para: string | null };
  aoFechar: () => void;
}

// A folha de conflito precisa da dose com os dois relatos. O outro pode estar fora do filtro.
export function ConflitoDoRegistro({ id, dose, aoFechar }: ConflitoDoRegistroProps) {
  const { id: paciente, fuso } = usarPaciente();
  const doses = usarDoses(paciente, { dia: diaEHora(dose.prevista_para ?? '', fuso).dia });
  const atual = doses.data?.doses.find(
    ({ prescricao_id, prevista_para }) => prescricao_id === dose.prescricao_id && prevista_para === dose.prevista_para,
  );
  // Uma recusa ganha o conflito depois de gravada: o relato em cache pode estar lá, ainda sem ele.
  const comORelato = atual?.registros.some((relato) => relato.id === id && relato.conflito !== null) ? atual : undefined;
  // A folha compara com o que a pessoa viu ao abrir: outra pode responder nesse meio-tempo.
  const [aoAbrir, setAoAbrir] = useState(comORelato);
  if (!aoAbrir && comORelato) setAoAbrir(comORelato);
  return (
    <Estado consulta={doses} vazio={SEM_VAZIO}>
      {() =>
        aoAbrir ? (
          <ConteudoDoConflito dose={aoAbrir} registros={atual?.registros ?? []} aoFechar={aoFechar} />
        ) : (
          <Texto papel="base">{doses.isFetching ? 'Buscando os dois registros.' : 'Não deu para achar os dois registros. Feche e tente de novo.'}</Texto>
        )
      }
    </Estado>
  );
}
