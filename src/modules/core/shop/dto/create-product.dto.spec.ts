import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { CreateProductDto } from './create-product.dto';
import { UpdateProductDto } from './update-product.dto';

// Те же опции, что у глобального пайпа в app.module.ts
const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  transformOptions: { enableImplicitConversion: true },
});

const create: ArgumentMetadata = { type: 'body', metatype: CreateProductDto };
const update: ArgumentMetadata = { type: 'body', metatype: UpdateProductDto };

describe('CreateProductDto', () => {
  it.each([
    { name: 'Стикеры' },
    { name: 'a'.repeat(100), description: 'a'.repeat(500), price: 100_000 },
    { name: 'Стикеры', price: 1, countries: ['RU', 'BY', 'KZ'] },
    { name: 'Стикеры', price: null, description: null, countries: [] },
    { name: 'Стикеры', isComingSoon: true, isActive: false },
  ])('accepts %j unchanged', async (body) => {
    await expect(pipe.transform(body, create)).resolves.toEqual(body);
  });

  it.each([
    {},
    { name: '' },
    { name: '   ' },
    { name: null },
    { name: 'a'.repeat(101) },
    { name: 'Стикеры', description: 'a'.repeat(501) },
    { name: 'Стикеры', price: 0 },
    { name: 'Стикеры', price: 1.5 },
    { name: 'Стикеры', price: -1 },
    { name: 'Стикеры', price: 100_001 },
    { name: 'Стикеры', countries: ['US'] },
    { name: 'Стикеры', countries: ['RU', 'RU'] },
    { name: 'Стикеры', countries: 'RU' },
    { name: 'Стикеры', countries: null },
    { name: 'Стикеры', isActive: 'no' },
    { name: 'Стикеры', type: 'FREE_LESSON' },
    { name: 'Стикеры', imageUrl: 'https://example.com/a.png' },
  ])('rejects %j', async (body) => {
    await expect(pipe.transform(body, create)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('reads boolean strings literally', async () => {
    await expect(
      pipe.transform(
        { name: 'Стикеры', isComingSoon: 'false', isActive: 'true' },
        create,
      ),
    ).resolves.toMatchObject({ isComingSoon: false, isActive: true });
  });
});

describe('UpdateProductDto', () => {
  it.each([{}, { price: null }, { description: null }, { isActive: false }])(
    'accepts %j unchanged',
    async (body) => {
      await expect(pipe.transform(body, update)).resolves.toEqual(body);
    },
  );

  it.each([
    { name: null },
    { name: ' ' },
    { countries: null },
    { price: 0 },
    { type: 'GENERAL' },
  ])('rejects %j', async (body) => {
    await expect(pipe.transform(body, update)).rejects.toMatchObject({
      status: 400,
    });
  });
});
