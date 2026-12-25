"""Offline tests with synthetic accounts."""
from types import SimpleNamespace
import account as a, sys, getpass, contextlib, io
from unittest.mock import patch
from unittest import TestCase, main
from contextlib import closing
class Test(TestCase):
    def test_expected_origin(self):
        with closing(a.UnitreeClient()) as client, patch.object(client._session,'request') as req:
            self.assertEqual(client.base_url,"https://global-robot-api.unitree.com/")
            self.assertTrue(client._session.verify)
            self.assertFalse(client._session.allow_redirects)
            self.assertFalse(client._session.trust_env)
            for verb, path in (('POST','x'),('GET','device/bind/list'),('GET','login/email')):
                with self.assertRaises(PermissionError): client._request(verb,path)
            client.base_url='https://example.invalid/'
            with self.assertRaises(PermissionError): client._request('POST','login/email')
            req.assert_not_called()

    def test_login_and_list(self):
        with closing(a.UnitreeClient()) as cloud,patch.object(cloud._session,'request') as r:
            r.return_value.status_code=200
            r.return_value.json.return_value={"code":100,"data":{"accessToken":"fake"}}
            cloud.login_email('test@example.invalid','dummy')
            r.return_value.json.return_value={"code":100,"data":[]}
            self.assertEqual(cloud.list_devices(),[])
            with self.assertRaises(PermissionError): cloud.list_devices()
            self.assertEqual(r.call_count,2)
            self.assertEqual([x.kwargs['url'] if 'url' in x.kwargs else x.args[-1] for x in r.call_args_list],[a.BASE+'login/email',a.BASE+'device/bind/list'])


    def test_config(self):
        import tempfile, json
        with tempfile.TemporaryDirectory() as folder:
            path = a.Path(folder) / "robot.json"
            self.assertIsNone(a.target(path))
            for ip in ("127.0.0.1", "8.8.8.8", "10.0.0.0", "go2.local", 123):
                path.write_text(json.dumps({"ip":ip,"serial":"example"}))
                self.assertIsNone(a.target(path))
            path.write_text(json.dumps({"ip":"10.12.34.56","serial":"example"}))
            self.assertEqual(a.target(path), ("10.12.34.56","example"))

    def test_select(self):
        device=SimpleNamespace(sn="example")
        self.assertIs(a.select_device([device],"example"), device)
        self.assertIsNone(a.select_device([device], "other"))
        self.assertIsNone(a.select_device([device, device], "example"))

    def test_bad_config_does_not_fall_back_to_any_robot(self):
        import json, tempfile
        with tempfile.TemporaryDirectory() as folder:
            path = a.Path(folder) / "robot.json"
            for value in (None, {}, {"ip": "10.0.0.2"}, {"ip": "10.0.0.2", "serial": " "},
                          {"ip": "10.0.0.2", "serial": "example", "unexpected": True}):
                path.write_text(json.dumps(value))
                self.assertIsNone(a.target(path))
            path.write_text("{")
            self.assertIsNone(a.target(path))
