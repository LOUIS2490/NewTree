ALTER TABLE nt_staff_users DROP CONSTRAINT nt_staff_users_role_check;
ALTER TABLE nt_staff_users ADD CONSTRAINT nt_staff_users_role_check CHECK (role IN ('admin','receiving','counter','driver'));
