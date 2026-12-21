import { Button, Stack, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { logoutCurrentSession } from '../utils/logout';

/**
 * Foydalanuvchida birorta sahifaga ruxsat yo'q (rol hali sozlanmagan). Bosh sahifa (`/`) endi dashboard
 * emas, balki birinchi ochiq sahifaga yo'naltiradi — ochiq sahifa bo'lmasa shu xabar ko'rsatiladi.
 */
const NoAccess = () => {
  const { t } = useTranslation();

  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
      <Stack align="center" gap="xs" maw={460} ta="center">
        <i className="fa-solid fa-lock" style={{ fontSize: 40, color: '#94a3b8' }} />
        <Title order={3}>{t('noAccess.title')}</Title>
        <Text c="dimmed">{t('noAccess.text')}</Text>
        <Button variant="light" mt="sm" onClick={() => void logoutCurrentSession()}>
          {t('noAccess.logout')}
        </Button>
      </Stack>
    </div>
  );
};

export default NoAccess;
