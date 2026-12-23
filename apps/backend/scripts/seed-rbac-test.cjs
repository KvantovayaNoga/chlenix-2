// Seed для RBAC-интеграционных тестов. Идемпотентен.
// Пользователи: <role>@test.local, пароль Test12345!
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const p = new PrismaClient();

const ORG = '11111111-1111-1111-1111-111111111111';
const DEPT_IT = 'd1000000-0000-0000-0000-000000000001';
const DEPT_ACC = 'd1000000-0000-0000-0000-000000000002';
const EMP_VIEWER = 'e1000000-0000-0000-0000-000000000001'; // Иванов — за ним ПК
const EMP_MOL = 'e1000000-0000-0000-0000-000000000002';    // Петров — МОЛ
const EQ_PC = 'f1000000-0000-0000-0000-000000000001';      // ноутбук Иванова
const EQ_SRV = 'f1000000-0000-0000-0000-000000000002';     // сервер Dell
const VM = 'a1000000-0000-0000-0000-000000000001';
const DC = 'b1000000-0000-0000-0000-000000000001';

(async () => {
  const hash = await bcrypt.hash('Test12345!', 12);
  await p.$transaction(async (tx) => {
    await tx.organization.upsert({
      where: { id: ORG }, update: {},
      create: { id: ORG, name: 'ООО Тест', shortName: 'Тест', legalForm: 'ООО', ogrn: '1234567890123', inn: '1234567890', kpp: '123456789', legalAddress: 'г. Москва, ул. Тестовая, 1' },
    });
    for (const [id, name] of [[DEPT_IT, 'ИТ'], [DEPT_ACC, 'Бухгалтерия']]) {
      await tx.department.upsert({ where: { id }, update: {}, create: { id, name, organizationId: ORG } });
    }
    let posIT = await tx.position.findFirst({ where: { name: 'Системный администратор', organizationId: ORG } });
    if (!posIT) posIT = await tx.position.create({ data: { name: 'Системный администратор', organizationId: ORG } });
    let posAcc = await tx.position.findFirst({ where: { name: 'Бухгалтер', organizationId: ORG } });
    if (!posAcc) posAcc = await tx.position.create({ data: { name: 'Бухгалтер', organizationId: ORG } });

    for (const r of ['admin', 'hr_specialist', 'sysadmin', 'materially_responsible', 'viewer']) {
      const email = r + '@test.local';
      await tx.user.upsert({
        where: { email },
        update: { role: r, isActive: true, password: hash, organizationId: ORG },
        create: { email, password: hash, fullName: 'Тест ' + r, role: r, isActive: true, organizationId: ORG },
      });
    }
    const uView = await tx.user.findUnique({ where: { email: 'viewer@test.local' } });
    const uMol = await tx.user.findUnique({ where: { email: 'materially_responsible@test.local' } });

    await tx.employee.upsert({
      where: { id: EMP_VIEWER }, update: { userId: uView.id },
      create: { id: EMP_VIEWER, lastName: 'Иванов', firstName: 'Иван', middleName: 'Иванович', positionId: posAcc.id, departmentId: DEPT_ACC, organizationId: ORG, userId: uView.id, hireDate: new Date('2024-01-10') },
    });
    await tx.employee.upsert({
      where: { id: EMP_MOL }, update: { userId: uMol.id },
      create: { id: EMP_MOL, lastName: 'Петров', firstName: 'Пётр', positionId: posIT.id, departmentId: DEPT_IT, organizationId: ORG, userId: uMol.id, hireDate: new Date('2023-05-01') },
    });

    await tx.dataCenter.upsert({
      where: { id: DC }, update: {},
      create: { id: DC, name: 'ЦОД Тест', owner: 'ООО Тест', address: 'Москва', organizationId: ORG },
    });

    await tx.equipment.upsert({
      where: { id: EQ_PC },
      update: { assignedToEmployeeId: EMP_VIEWER, materiallyResponsibleEmployeeId: EMP_MOL },
      create: {
        id: EQ_PC, inventoryNumber: 'ИНВ-001', name: 'Ноутбук Lenovo ThinkPad X1', category: 'computer',
        brand: 'Lenovo', model: 'ThinkPad X1', serialNumber: 'SN-SECRET-001', condition: 'exploitation',
        organizationId: ORG, assignedToEmployeeId: EMP_VIEWER, materiallyResponsibleEmployeeId: EMP_MOL,
        cpuCores: 12, ramGB: 32, diskGB: 1000, notes: 'секретные заметки',
      },
    });
    await tx.equipment.upsert({
      where: { id: EQ_SRV },
      update: { materiallyResponsibleEmployeeId: EMP_MOL, dataCenterId: DC },
      create: {
        id: EQ_SRV, inventoryNumber: 'ИНВ-002', name: 'Сервер Dell R740', category: 'server',
        brand: 'Dell', model: 'R740', serialNumber: 'SN-SECRET-002', condition: 'exploitation',
        organizationId: ORG, materiallyResponsibleEmployeeId: EMP_MOL, serverRole: 'Гиперхост VMware',
        dataCenterId: DC, locationType: 'data_center',
      },
    });

    await tx.virtualMachine.upsert({
      where: { id: VM }, update: { hostServerId: EQ_SRV },
      create: { id: VM, name: 'vm-test-01', hostname: 'vm-test-01.local', os: 'Debian 12', hostServerId: EQ_SRV, organizationId: ORG },
    });
  });
  console.log('seed ok');
})().catch((e) => { console.error(e.message || e); process.exit(1); });
