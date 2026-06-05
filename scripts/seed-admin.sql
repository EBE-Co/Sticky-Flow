INSERT INTO `user` (id, username, display_name, password_hash)
VALUES ('user-admin','admin','Admin','$2b$10$LEIaEDfLPY4Mp/ovziW5TuBnEyUkDwz7.iEKoYHcMughjXi67iGQy')
ON DUPLICATE KEY UPDATE
  username='admin',
  display_name='Admin',
  password_hash='$2b$10$LEIaEDfLPY4Mp/ovziW5TuBnEyUkDwz7.iEKoYHcMughjXi67iGQy';
SELECT id, username, display_name FROM `user`;
