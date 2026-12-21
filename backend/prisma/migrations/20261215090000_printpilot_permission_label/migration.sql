UPDATE "Permission"
SET description = 'Configure general PrintPilot settings'
WHERE code = 'system.settings.manage'
  AND description = 'Configure general PMS settings';
