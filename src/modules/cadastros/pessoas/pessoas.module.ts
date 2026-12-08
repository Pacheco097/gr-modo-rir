import { Module } from '@nestjs/common';
import { PessoasController } from './pessoas.controller';
import { PessoasService } from './pessoas.service';
import { ConsultaCnpjService } from './consulta-cnpj.service';

@Module({
  controllers: [PessoasController],
  providers: [PessoasService, ConsultaCnpjService],
  exports: [PessoasService],
})
export class PessoasModule {}
