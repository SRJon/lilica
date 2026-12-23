import { Suspense } from 'react';
import { useWindowDimensions } from 'react-native';
import { Tabs } from 'expo-router';
import { Carregando } from '../../componentes/Carregando';
import { AcimaDaNavegacao, DentroDasAbas, Navegacao } from '../../componentes/Navegacao';
import { tokens } from '../../tema/tokens';

export default function AbasLayout() {
  const { width } = useWindowDimensions();
  const lateral = width >= tokens.medida.quebraComputador;
  return (
    <Tabs
      tabBar={() => <Navegacao />}
      screenOptions={{ headerShown: false, tabBarPosition: lateral ? 'left' : 'bottom' }}
      // Suspense por tela: a navegação continua à vista durante a carga.
      screenLayout={({ children }) => (
        <AcimaDaNavegacao.Provider value={!lateral}>
          <DentroDasAbas.Provider value>
            <Suspense fallback={<Carregando />}>{children}</Suspense>
          </DentroDasAbas.Provider>
        </AcimaDaNavegacao.Provider>
      )}
    />
  );
}
