import journal from './meta/_journal.json';
import m0000 from './0000_init.sql';
import m0001 from './0001_add_meta_connections.sql';
import m0002 from './0002_organisation_wide_meta_connection.sql';

export default {
  journal,
  migrations: {
    m0000,
    m0001,
    m0002,
  },
};
