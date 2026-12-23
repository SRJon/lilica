import { useLocalSearchParams } from 'expo-router';
import { FichaDoRemedio } from '../../../telas/FichaDoRemedio';

export default function RotaDaFicha() {
  const { remedio } = useLocalSearchParams<{ remedio: string | string[] }>();
  const id = Array.isArray(remedio) ? remedio[0] : remedio;
  return <FichaDoRemedio key={id} id={id} />;
}
