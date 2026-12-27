import { importCatalog } from '@/infrastructure/locations/importCatalog';
export const POST = (request: Request) => importCatalog(request, 'station');
