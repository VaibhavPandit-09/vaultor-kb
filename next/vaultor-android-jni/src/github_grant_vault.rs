use jni::{
    objects::{JByteArray, JObject, JValue},
    JNIEnv,
};
use std::cell::RefCell;
use vaultor_next::synced_library_auth::{Error, Vault};
use zeroize::Zeroizing;

const MAX_GRANT_BYTES: usize = 4096;

pub(crate) struct AndroidGrantVault<'a, 'env, 'local> {
    pub(crate) env: &'a RefCell<&'env mut JNIEnv<'local>>,
    pub(crate) store: &'a JObject<'local>,
}

impl AndroidGrantVault<'_, '_, '_> {
    fn finish<T>(env: &mut JNIEnv, result: jni::errors::Result<T>) -> Result<T, Error> {
        if env.exception_check().map_err(|_| Error::Storage)? {
            env.exception_clear().map_err(|_| Error::Storage)?;
            return Err(Error::Storage);
        }
        result.map_err(|_| Error::Storage)
    }
}

impl Vault for AndroidGrantVault<'_, '_, '_> {
    fn load(&mut self, key: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Error> {
        let mut env = self.env.try_borrow_mut().map_err(|_| Error::Storage)?;
        let result = env.with_local_frame(8, |env| {
            let scope = JObject::from(env.new_string(key)?);
            let result = env
                .call_method(
                    self.store,
                    "readGrant",
                    "(Ljava/lang/String;)[B",
                    &[JValue::Object(&scope)],
                )?
                .l()?;
            if result.is_null() {
                return Ok(None);
            }
            let array = JByteArray::from(result);
            let length = env.get_array_length(&array)? as usize;
            if !(1..=MAX_GRANT_BYTES).contains(&length) {
                return Ok(Some(Zeroizing::new(Vec::new())));
            }
            let data = Zeroizing::new(env.convert_byte_array(&array)?);
            env.set_byte_array_region(&array, 0, &vec![0; length])?;
            Ok(Some(data))
        });
        match Self::finish(&mut env, result)? {
            Some(bytes) if bytes.is_empty() => Err(Error::Storage),
            result => Ok(result),
        }
    }

    fn replace(&mut self, key: &str, data: &[u8]) -> Result<(), Error> {
        if !(1..=MAX_GRANT_BYTES).contains(&data.len()) {
            return Err(Error::Storage);
        }
        let mut env = self.env.try_borrow_mut().map_err(|_| Error::Storage)?;
        let result = env.with_local_frame(8, |env| {
            let scope = JObject::from(env.new_string(key)?);
            let bytes = JObject::from(env.byte_array_from_slice(data)?);
            env.call_method(
                self.store,
                "replaceGrant",
                "(Ljava/lang/String;[B)V",
                &[JValue::Object(&scope), JValue::Object(&bytes)],
            )?
            .v()
        });
        Self::finish(&mut env, result)
    }

    fn remove(&mut self, key: &str) -> Result<(), Error> {
        let mut env = self.env.try_borrow_mut().map_err(|_| Error::Storage)?;
        let result = env.with_local_frame(4, |env| {
            let scope = JObject::from(env.new_string(key)?);
            env.call_method(
                self.store,
                "removeGrant",
                "(Ljava/lang/String;)V",
                &[JValue::Object(&scope)],
            )?
            .v()
        });
        Self::finish(&mut env, result)
    }
}
