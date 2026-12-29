import { useRef, useState, type ClipboardEvent } from "react";
import { ImagePlus, LoaderCircle, X } from "lucide-react";
import { PHOTO_FILE_LIMIT_MB, PHOTO_TYPES, preparePhoto } from "@/lib/prepare-photo";
import "./debate-photo.css";

export function useDebatePhoto() {
  const [photo, setPhoto] = useState<string>();
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);

  function clear() {
    revision.current++;
    setPhoto(undefined);
    setProcessing(false);
    setError("");
  }

  async function attach(files: FileList) {
    if (!files.length) return;
    clear();
    if (files.length > 1) {
      setError("사진은 한 장만 첨부할 수 있습니다.");
      return;
    }
    const current = revision.current;
    setProcessing(true);
    try {
      const url = await preparePhoto(files[0]);
      if (revision.current === current) setPhoto(url);
    } catch (cause) {
      if (revision.current === current) setError(cause instanceof Error ? cause.message : "사진을 첨부하지 못했습니다.");
    } finally {
      if (revision.current === current) setProcessing(false);
    }
  }

  function paste(event: ClipboardEvent) {
    const files = event.clipboardData.files;
    if (!files[0]?.type.startsWith("image/")) return;
    event.preventDefault();
    void attach(files);
  }

  return { photo, processing, error, clear, attach, paste };
}

export function PhotoPreview({ photo }: { photo: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" className="debate-photo-preview" aria-label="첨부 사진 크게 보기" onClick={() => dialog.current?.showModal()}>
      <img src={photo} alt="첨부 사진"/>
    </button>
    <dialog className="debate-photo-dialog" ref={dialog} aria-label="첨부 사진" onCancel={event => event.stopPropagation()} onClick={event => {
      if (event.target === event.currentTarget) event.currentTarget.close();
    }}>
      <button type="button" className="icon-button" aria-label="사진 닫기" onClick={() => dialog.current?.close()}><X size={19}/></button>
      <img src={photo} alt="토론에 첨부한 사진"/>
    </dialog>
  </>;
}

export function PhotoPicker({ attachment, disabled }: { attachment: ReturnType<typeof useDebatePhoto>; disabled: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  const { photo, processing, error, clear, attach } = attachment;
  return <div className="debate-photo-picker">
    <input type="file" hidden ref={picker} accept={PHOTO_TYPES.join(",")} disabled={disabled || processing}
      aria-label="토론 사진 선택" onChange={event => {
        const input = event.currentTarget;
        if (input.files) void attach(input.files);
        input.value = "";
      }}/>
    {photo && <PhotoPreview photo={photo}/>}
    <button type="button" className="debate-photo-select" disabled={disabled || processing} onClick={() => picker.current?.click()}>
      {processing ? <LoaderCircle className="spin" size={15}/> : <ImagePlus size={15}/>}
      {processing ? "사진 준비 중" : photo ? "사진 교체" : "사진 첨부"}
    </button>
    <span role={error ? "alert" : "status"}>{error || (photo
      ? "첨부한 사진은 토론 기록에 저장되지 않습니다."
      : `JPG, PNG, WebP · 최대 ${PHOTO_FILE_LIMIT_MB}MB · 1장`)}</span>
    {error && <button type="button" className="text-button" disabled={disabled} onClick={clear}>사진 없이 계속</button>}
    {(photo || processing) && <button type="button" className="icon-button" aria-label="첨부 사진 삭제"
      disabled={disabled} onClick={clear}><X size={17}/></button>}
  </div>;
}
