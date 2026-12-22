import { NotFoundException } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TelegramNotifier } from '../../common/telegram/telegram.notifier';
import { MaterialsService } from './materials.service';
import { studentMaterialWhere } from './student-select';

describe('MaterialsService reads', () => {
  const material = {
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn().mockResolvedValue({ fileData: Buffer.from('x') }),
  };
  const service = new MaterialsService(
    { material } as unknown as PrismaService,
    {} as AuditService,
    {} as TelegramNotifier,
  );

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['excludes draft report files for a student', true, studentMaterialWhere],
    ['reads every file for staff and teachers', false, {}],
  ])('%s', async (_, forStudent, extraWhere) => {
    await service.findByLessonId('l1', forStudent);
    await service.findFile('m1', 'l1', forStudent);

    const [[list]] = material.findMany.mock.calls as [[{ where: object }]];
    const [[file]] = material.findFirst.mock.calls as [[{ where: object }]];
    expect(list.where).toEqual({ lessonId: 'l1', ...extraWhere });
    expect(file.where).toEqual({ id: 'm1', lessonId: 'l1', ...extraWhere });
  });
});

describe('MaterialsService.remove', () => {
  it('does not delete a material from a different lesson even for staff', async () => {
    const material = {
      findFirst: jest.fn().mockResolvedValue(null),
      delete: jest.fn(),
    };
    const service = new MaterialsService(
      { material } as unknown as PrismaService,
      {} as AuditService,
      {} as TelegramNotifier,
    );

    await expect(
      service.remove('foreign-file', 'route-lesson'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(material.findFirst).toHaveBeenCalledWith({
      where: { id: 'foreign-file', lessonId: 'route-lesson' },
      select: { lessonId: true },
    });
    expect(material.delete).not.toHaveBeenCalled();
  });
});
