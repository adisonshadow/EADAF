import { PlusOutlined } from '@ant-design/icons';
import { Upload, Space, Typography } from 'antd';
import { message } from '@/utils/antdAppApis';
import type { UploadFile, UploadProps } from 'antd';
import ImgCrop from 'antd-img-crop';
import React, { useEffect, useRef, useState } from 'react';
import { SYSTEM_STORAGE_BUCKET_CODE } from '@/constants/storage';
import { postStorageObjectUpload } from '@/services/EADAF/api/storage';
import { isApiSuccess, getApiData } from '@/utils/apiResponse';
import { resolveMediaUrl } from '@/utils/mediaUrl';
import { isSvgFile, prepareLogoUploadFile } from '@/utils/prepareLogoUploadFile';
import { formatImageFormatList, imageFormatOfFile, validateFileUpload } from '@/utils/fileStorage';
import { useFileStorageLimits } from '@/hooks/useFileStorageLimits';

const { Text } = Typography;

export interface StorageImageUploadProps {
  value?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  /** 压缩长边上限（像素） */
  maxEdge?: number;
  aspect?: number;
  uploadLabel?: string;
  hint?: React.ReactNode;
}

const StorageImageUpload: React.FC<StorageImageUploadProps> = ({
  value,
  onChange,
  disabled,
  maxEdge = 648,
  aspect = 1,
  uploadLabel = '上传图片',
  hint,
}) => {
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [previewBroken, setPreviewBroken] = useState(false);
  const blobUrlRef = useRef<string | undefined>(undefined);
  const storageLimits = useFileStorageLimits();

  const revokeBlob = () => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = undefined;
    }
  };

  /**
   * 已有值先预加载一次：
   * 值可能是已删除对象 / 失效外链，直接塞进 Upload 会渲染出浏览器的 broken image。
   * 加载失败时保持"空"状态（只显示上传入口），并给一行提示，不静默清空表单值。
   */
  useEffect(() => {
    const previewUrl = resolveMediaUrl(value);
    if (!previewUrl) {
      setPreviewBroken(false);
      if (!blobUrlRef.current) {
        setFileList([]);
      }
      return undefined;
    }

    let cancelled = false;
    const img = new window.Image();
    img.onload = () => {
      if (cancelled) return;
      setPreviewBroken(false);
      setFileList([
        {
          uid: value || '-1',
          name: 'image',
          status: 'done',
          url: previewUrl,
        },
      ]);
      revokeBlob();
    };
    img.onerror = () => {
      if (cancelled) return;
      setPreviewBroken(true);
      setFileList([]);
    };
    img.src = previewUrl;

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [value]);

  useEffect(() => () => revokeBlob(), []);

  const customRequest: UploadProps['customRequest'] = async ({ file, onSuccess, onError }) => {
    try {
      const prepared = await prepareLogoUploadFile(file as File, maxEdge);
      // 裁剪/压缩后的文件才是真正要上传的，按它校验大小与格式
      const invalid = validateFileUpload(prepared, storageLimits);
      if (invalid) {
        message.error(invalid);
        onError?.(new Error(invalid));
        return;
      }
      revokeBlob();
      const localUrl = URL.createObjectURL(prepared);
      blobUrlRef.current = localUrl;
      setFileList([
        {
          uid: 'uploading',
          name: prepared.name,
          status: 'uploading',
          url: localUrl,
        },
      ]);

      const fd = new FormData();
      fd.append('file', prepared);
      fd.append('bucketCode', SYSTEM_STORAGE_BUCKET_CODE);
      const res = await postStorageObjectUpload(fd);
      if (!isApiSuccess(res)) {
        message.error('上传失败');
        revokeBlob();
        setFileList([]);
        onError?.(new Error('上传失败'));
        return;
      }
      const data = getApiData<API.StorageObject>(res);
      if (!data?.objectId) {
        revokeBlob();
        setFileList([]);
        onError?.(new Error('无效响应'));
        return;
      }

      const previewUrl = resolveMediaUrl(data.objectId) || localUrl;
      setFileList([
        {
          uid: data.objectId,
          name: data.name || 'image',
          status: 'done',
          url: previewUrl,
        },
      ]);
      onChange?.(data.objectId);
      onSuccess?.(data);
      message.success('上传成功');
    } catch (error) {
      revokeBlob();
      setFileList([]);
      onError?.(error as Error);
      message.error('上传失败');
    }
  };

  const beforeUpload: UploadProps['beforeUpload'] = (file) => {
    const format = imageFormatOfFile(file);
    const isImage = file.type.startsWith('image/') || isSvgFile(file) || Boolean(format && storageLimits.imageFormats.includes(format));
    if (!isImage) {
      message.error('只能上传图片文件');
      return Upload.LIST_IGNORE;
    }
    if (format && !storageLimits.imageFormats.includes(format)) {
      message.error(`图片格式不支持，仅允许 ${formatImageFormatList(storageLimits)}`);
      return Upload.LIST_IGNORE;
    }
    return true;
  };

  const uploadNode = (
    <ImgCrop
      rotationSlider
      aspect={aspect}
      quality={0.9}
      fillColor="transparent"
      beforeCrop={(file) => !isSvgFile(file)}
    >
      <Upload
        listType="picture-card"
        fileList={fileList}
        maxCount={1}
        disabled={disabled}
        customRequest={customRequest}
        beforeUpload={beforeUpload}
        onRemove={() => {
          revokeBlob();
          setFileList([]);
          onChange?.('');
          return true;
        }}
        accept="image/*,.svg"
      >
        {fileList.length >= 1 ? null : (
          <div>
            <PlusOutlined />
            <div style={{ marginTop: 8 }}>{uploadLabel}</div>
          </div>
        )}
      </Upload>
    </ImgCrop>
  );

  const limitText = `支持 ${formatImageFormatList(storageLimits)}，不超过 ${storageLimits.imageMaxMb} MB`;

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {uploadNode}
      {previewBroken ? (
        <Text type="warning" style={{ fontSize: 12 }}>
          图片无法加载，请重新上传
        </Text>
      ) : null}
      {hint ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {hint}
        </Text>
      ) : null}
      <Text type="secondary" style={{ fontSize: 12 }}>
        {limitText}
      </Text>
    </Space>
  );
};

export default StorageImageUpload;
